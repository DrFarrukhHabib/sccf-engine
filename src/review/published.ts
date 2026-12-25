/**
 * What a new draft changes in the published record beyond its result and answers (code review of 25 December 2026).
 * Clients also receive the token's addresses, its original, its company and its metal, and the public text. A re-review
 * that changes one of the first four always goes to the Scholar; one that changes only the text is confirmed once the
 * Checker has passed it (his decision, 25 December 2026).
 */
import { chainIdFor, servedAddress } from "../chains";
import { wrapLinks } from "../wraplinks";

export interface RecordChanges {
  /** Changed facts, each a plain sentence for the Scholar. */
  facts: string[];
  /** Whether any of the public texts differs. */
  text: boolean;
}

type Net = { asset_id: string; ruling_id: string | null; network: string; address: string; approved: number };
interface Draft {
  id: string; asset_id: string; pub: string; what: string | null; why: string | null; how: string | null; know: string | null;
  p_what: string | null; p_why: string | null; p_how: string | null; p_know: string | null;
  company: string | null; p_company: string | null; metal: string | null; p_metal: string | null; original: string | null; feature: number | null;
}

const LIVE = (r: string) => `EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = ${r} AND s.role IN ('approved', 'standing'))
  AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = ${r} AND e.type = 'Return')`;
const COMPANY = (r: string) => `(SELECT c.name || ' (' || c.stock_ticker || ', ' || c.exchange || ')' FROM ruling_company c WHERE c.ruling_id = ${r})`;
const METAL = (r: string) => `(SELECT m.metal FROM ruling_metal m WHERE m.ruling_id = ${r})`;

/** One address however its network is spelled: "Ethereum" and "ERC-20", in any letter case, are the same. */
const addressKey = (n: Net) => {
  const chain = chainIdFor(n.network);
  return `${chain ?? n.network.trim().toLowerCase()}|${servedAddress(chain, n.address.trim())}`;
};

/**
 * Compares drafts with their tokens' published rulings. A token with no published ruling is left out: nothing is replaced.
 * Four queries, however many drafts, because the free plan allows only 50 per request.
 */
export async function recordChanges(db: D1Database, draftIds: string[]): Promise<Map<string, RecordChanges>> {
  const out = new Map<string, RecordChanges>();
  if (draftIds.length === 0) return out;
  const drafts = (await db.prepare(
    `SELECT d.*, t.what, t.why, t.how, t.know, pt.what AS p_what, pt.why AS p_why, pt.how AS p_how, pt.know AS p_know,
       ${COMPANY("d.id")} AS company, ${COMPANY("d.pub")} AS p_company, ${METAL("d.id")} AS metal, ${METAL("d.pub")} AS p_metal,
       u.underlying_asset_id AS original, u.has_feature AS feature
     FROM (SELECT r.id, r.asset_id, (SELECT p.id FROM rulings p JOIN signatures ps ON ps.ruling_id = p.id AND ps.role IN ('approved', 'standing')
         WHERE p.asset_id = r.asset_id AND p.id != r.id AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = p.id AND e.type = 'Return')
         ORDER BY ps.at DESC LIMIT 1) AS pub
       FROM rulings r WHERE r.id IN (SELECT value FROM json_each(?1))) d
     LEFT JOIN public_fields t ON t.ruling_id = d.id LEFT JOIN public_fields pt ON pt.ruling_id = d.pub LEFT JOIN ruling_underlying u ON u.ruling_id = d.id
     WHERE d.pub IS NOT NULL`,
  ).bind(JSON.stringify(draftIds)).all<Draft>()).results;
  if (drafts.length === 0) return out;

  const assets = JSON.stringify([...new Set(drafts.map((d) => d.asset_id))]);
  const nets = (await db.prepare(
    `SELECT n.asset_id, n.ruling_id, n.network, n.address, (n.ruling_id IS NULL OR (${LIVE("n.ruling_id")})) AS approved
     FROM network_addresses n WHERE n.asset_id IN (SELECT value FROM json_each(?1)) ORDER BY n.network, n.address`,
  ).bind(assets).all<Net>()).results;
  const links = await wrapLinks(db);
  const originals = [...new Set(drafts.flatMap((d) => [d.original, links.get(d.asset_id)?.originalAssetId ?? null]).filter((x): x is string => !!x))];
  const names = new Map((originals.length ? (await db.prepare("SELECT id, name FROM assets WHERE id IN (SELECT value FROM json_each(?1))")
    .bind(JSON.stringify(originals)).all<{ id: string; name: string }>()).results : []).map((a) => [a.id, a.name]));
  const name = (id: string) => `${names.get(id) ?? id} (${id})`;

  for (const d of drafts) {
    const facts: string[] = [];
    const mine = nets.filter((n) => n.asset_id === d.asset_id);
    // What clients see today: the published ruling's own addresses or, when it has none, the token's earlier approved ones.
    const own = mine.filter((n) => n.ruling_id === d.pub);
    const before = new Map((own.length ? own : mine.filter((n) => n.approved === 1)).map((n) => [addressKey(n), n]));
    const after = new Map(mine.filter((n) => n.ruling_id === d.id).map((n) => [addressKey(n), n]));
    for (const [k, n] of after) if (!before.has(k)) facts.push(`New address on ${n.network}: ${n.address}.`);
    for (const [k, n] of before) if (!after.has(k)) facts.push(`Address no longer listed on ${n.network}: ${n.address}.`);

    const link = links.get(d.asset_id);
    if ((d.original ?? null) !== (link?.originalAssetId ?? null))
      facts.push(`The token it copies: ${link ? name(link.originalAssetId) : "none recorded"} before, ${d.original ? name(d.original) : "none"} now.`);
    else if (link && link.hasFeature !== (d.feature === 1))
      facts.push(d.feature === 1 ? "It now counts as a copy that adds a feature of its own." : "It no longer counts as a copy that adds a feature of its own.");
    if ((d.company ?? null) !== (d.p_company ?? null)) facts.push(`The company: ${d.p_company ?? "none recorded"} before, ${d.company ?? "none"} now.`);
    if ((d.metal ?? null) !== (d.p_metal ?? null)) facts.push(`The metal: ${d.p_metal ?? "none recorded"} before, ${d.metal ?? "none"} now.`);

    const same = (a: string | null, b: string | null) => (a ?? "").trim() === (b ?? "").trim();
    out.set(d.id, { facts, text: !(same(d.what, d.p_what) && same(d.why, d.p_why) && same(d.how, d.p_how) && same(d.know, d.p_know)) });
  }
  return out;
}
