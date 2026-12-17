/**
 * Wrapped or bridged copies with their own ruling (for example WBTC) follow their original's current ruling
 * (token identity, design of 17 December 2026, PR 3 of 4; approved by the Scholar the same day).
 *
 * The link comes from the copy's approved WRAP ruling (stored with the draft since this change) or, for WRAP rulings
 * drafted earlier, from a link the AI Analyst proposed and the Scholar confirmed.
 */
import { Refused } from "./review/approve";
import { Conflict } from "./copies";

export interface Link { originalAssetId: string; hasFeature: boolean }

const SIGNED = "s.role IN ('approved', 'standing')";

/** Each linked copy's link in force on a moment (default: now). Few rows; one query. */
export async function wrapLinks(db: D1Database, asOf = "9999-12-31"): Promise<Map<string, Link>> {
  const { results } = await db.prepare(
    `SELECT r.asset_id AS copy, u.underlying_asset_id AS original, u.has_feature AS feature, s.at AS at
     FROM ruling_underlying u JOIN rulings r ON r.id = u.ruling_id JOIN signatures s ON s.ruling_id = r.id AND ${SIGNED}
     WHERE s.at <= ?1 AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return' AND e.at <= ?1)
     UNION ALL
     SELECT p.copy_asset_id, p.original_asset_id, p.has_feature, d.at
     FROM wrap_link_proposals p JOIN wrap_link_decisions d ON d.proposal_id = p.id
     WHERE d.decision = 'confirmed' AND d.at <= ?1
     ORDER BY 4`,
  ).bind(asOf).all<{ copy: string; original: string; feature: number; at: string }>();
  const out = new Map<string, Link>();
  for (const r of results) out.set(r.copy, { originalAssetId: r.original, hasFeature: r.feature === 1 }); // the newest wins
  return out;
}

/** How strict a public status is. A copy with an added feature takes the stricter of its own and its original's. */
export function strictness(status: string): number {
  if (status === "Halal") return 0;
  if (status === "Check the company") return 1;
  if (status === "Doubtful") return 2;
  return 3; // Haram, Haram: not an asset
}

const APPROVED = `EXISTS (SELECT 1 FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND ${SIGNED}
  WHERE r.asset_id = ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return'))`;

/** The AI Analyst proposes the original of a WRAP token ruled before links were stored. The Scholar confirms. */
export async function proposeLink(db: D1Database, b: { copyAssetId?: string; originalAssetId?: string; hasFeature?: unknown; note?: string }, now = new Date().toISOString()) {
  const copy = b.copyAssetId?.trim(), original = b.originalAssetId?.trim(), note = b.note?.trim();
  if (!copy || !original) throw new Refused("copyAssetId and originalAssetId are required");
  if (typeof b.hasFeature !== "boolean") throw new Refused("hasFeature must be true or false: does the copy add a feature such as yield (WRAP-4)?");
  if (!note) throw new Refused("note is required: one sentence on why this is the original (with its source)");
  if (copy === original) throw new Refused("The original must be a different token");
  const c = await db.prepare(`SELECT class, ${APPROVED} AS approved FROM assets WHERE id = ?`).bind(copy, copy).first<{ class: string; approved: number }>();
  if (!c?.approved || c.class !== "WRAP") throw new Refused(`${copy} is not a wrapped token with an approved ruling`);
  if (!(await db.prepare(`SELECT ${APPROVED} AS ok`).bind(original).first<{ ok: number }>())?.ok)
    throw new Refused(`${original} has no approved ruling`);
  if ((await wrapLinks(db)).has(copy)) throw new Conflict(`${copy} is already linked to its original`);
  if (await db.prepare("SELECT 1 FROM wrap_link_proposals p WHERE p.copy_asset_id = ? AND NOT EXISTS (SELECT 1 FROM wrap_link_decisions d WHERE d.proposal_id = p.id)").bind(copy).first())
    throw new Conflict(`${copy} already has a link waiting for the Scholar`);
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO wrap_link_proposals (id, copy_asset_id, original_asset_id, has_feature, note, at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, copy, original, b.hasFeature ? 1 : 0, note, now).run();
  return id;
}

export async function decideLink(db: D1Database, proposalId: string, decision: "confirmed" | "rejected", opts: { note?: string; by: string }, now = new Date().toISOString()) {
  const p = await db.prepare("SELECT p.id, EXISTS (SELECT 1 FROM wrap_link_decisions d WHERE d.proposal_id = p.id) AS decided FROM wrap_link_proposals p WHERE p.id = ?")
    .bind(proposalId).first<{ id: string; decided: number }>();
  if (!p) throw new Refused("No such link proposal");
  if (p.decided) throw new Refused("This link has already been decided");
  if (decision === "rejected" && !opts.note?.trim()) throw new Refused("Say what is wrong with this link");
  await db.prepare("INSERT INTO wrap_link_decisions (proposal_id, decision, note, by_whom, at) VALUES (?, ?, ?, ?, ?)")
    .bind(proposalId, decision, opts.note?.trim() || null, opts.by, now).run();
}

/** Link proposals waiting for the Scholar, with both tokens' names. */
export async function pendingLinks(db: D1Database) {
  return (await db.prepare(
    `SELECT p.*, c.name AS copy_name, c.ticker AS copy_ticker, o.name AS original_name, o.ticker AS original_ticker
     FROM wrap_link_proposals p JOIN assets c ON c.id = p.copy_asset_id JOIN assets o ON o.id = p.original_asset_id
     WHERE NOT EXISTS (SELECT 1 FROM wrap_link_decisions d WHERE d.proposal_id = p.id) ORDER BY p.at`,
  ).all<Record<string, any>>()).results;
}

/**
 * The AI Analyst's link work: approved WRAP tokens with no link and no proposal waiting (with the Scholar's note if he
 * rejected the last one), and linked copies whose original changed after the copy was last approved (re-review them).
 */
export async function linkQueue(db: D1Database) {
  const links = await wrapLinks(db);
  const wraps = (await db.prepare(
    `SELECT a.id AS assetId, a.name, a.ticker,
       (SELECT d.note FROM wrap_link_proposals p JOIN wrap_link_decisions d ON d.proposal_id = p.id
        WHERE p.copy_asset_id = a.id AND d.decision = 'rejected' ORDER BY d.at DESC LIMIT 1) AS rejectedNote
     FROM assets a WHERE a.class = 'WRAP' AND ${APPROVED.replace("?", "a.id")}
       AND NOT EXISTS (SELECT 1 FROM wrap_link_proposals p WHERE p.copy_asset_id = a.id
         AND NOT EXISTS (SELECT 1 FROM wrap_link_decisions d WHERE d.proposal_id = p.id))
     ORDER BY a.id`,
  ).all<{ assetId: string; name: string; ticker: string; rejectedNote: string | null }>()).results.filter((w) => !links.has(w.assetId));
  // When each asset's published ruling last changed (approved, or withdrawn).
  const changed = new Map<string, string>();
  for (const r of (await db.prepare(
    `SELECT r.asset_id, s.at FROM signatures s JOIN rulings r ON r.id = s.ruling_id WHERE ${SIGNED}
     UNION ALL
     SELECT e.asset_id, e.at FROM events e WHERE e.type = 'Return' AND EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = e.ruling_id AND ${SIGNED})`,
  ).all<{ asset_id: string; at: string }>()).results) if (r.at > (changed.get(r.asset_id) ?? "")) changed.set(r.asset_id, r.at);
  const drafting = new Set((await db.prepare(
    `SELECT DISTINCT r.asset_id FROM rulings r
     WHERE NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = r.id AND ${SIGNED})
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
       AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = r.id)`,
  ).all<{ asset_id: string }>()).results.map((r) => r.asset_id));
  const followOriginal = [...links].filter(([copy, l]) => !drafting.has(copy) && (changed.get(l.originalAssetId) ?? "") > (changed.get(copy) ?? ""))
    .map(([copy, l]) => ({ assetId: copy, originalAssetId: l.originalAssetId, originalChangedAt: changed.get(l.originalAssetId) }));
  return { unlinked: wraps, followOriginal };
}
