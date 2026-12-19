/**
 * The Checker: a second AI, in its own nightly run, that opens the sources of each waiting draft and confirms that they
 * support it (agreed with the Scholar on 19 December 2026). It may send a faulty draft back to the AI Analyst without
 * asking him. It never approves a draft, never changes a result, and never touches a published ruling.
 */
import { assertOpen, getRuling, Refused } from "./approve";

/** Starts the question that carries the Checker's note. It is not an answer of the Scholar and can never be cited as one. */
export const CHECKER_RETURN = "Returned by the Checker";
/** After this many Checker returns of a token with no decision by the Scholar in between, the draft goes to him instead. */
export const MAX_RETURNS = 2;
export const CHECK_BATCH = 25;

export type Verdict = "passed" | "returned" | "attention";
export interface Problem { where: string; problem: string; sourceUrl?: string }

/** Drafts waiting for the Scholar that the Checker has not looked at. A draft about to be redone is left out. */
const UNCHECKED = `FROM rulings r JOIN assets a ON a.id = r.asset_id
  WHERE NOT EXISTS (SELECT 1 FROM draft_checks d WHERE d.ruling_id = r.id)
    AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = r.id AND s.role IN ('approved', 'standing'))
    AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
    AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = r.id)
    AND NOT EXISTS (SELECT 1 FROM rulings n JOIN signatures s ON s.ruling_id = n.id AND s.role IN ('approved', 'standing')
      WHERE n.asset_id = r.asset_id AND n.created_at > r.created_at)
    AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.answer IS NOT NULL AND q.applied = 0
      AND (q.ruling_id = r.id OR (q.ruling_id IS NULL AND q.asset_id = r.asset_id)) AND q.answered_at > r.created_at)`;

export const uncheckedDrafts = async (db: D1Database, limit = CHECK_BATCH) =>
  (await db.prepare(`SELECT r.id AS rulingId, r.asset_id AS assetId, a.name, a.ticker, r.status, r.code, r.created_at AS createdAt ${UNCHECKED} ORDER BY r.created_at, r.rowid LIMIT ?`)
    .bind(limit).all<{ rulingId: string; assetId: string; name: string; ticker: string; createdAt: string }>()).results;

/** How many drafts wait for the Checker, and since when the oldest has. One query. */
export const uncheckedCount = async (db: D1Database) =>
  (await db.prepare(`SELECT COUNT(*) AS n, MIN(r.created_at) AS oldest ${UNCHECKED}`).first<{ n: number; oldest: string | null }>())!;

const json = (s: string | null) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** The Scholar's newest instruction on a token: his note on a return or reopen, or his answer to a question. */
const instruction = (db: D1Database, assetId: string) => db.prepare(
  `SELECT question, answer, answered_at AS at FROM questions WHERE asset_id = ? AND answer IS NOT NULL AND question NOT LIKE '${CHECKER_RETURN}%'
   ORDER BY answered_at DESC LIMIT 1`,
).bind(assetId).first<{ question: string; answer: string; at: string }>();

/** Everything the Checker needs to check one draft. */
export async function draftForCheck(db: D1Database, id: string) {
  const r = await db.prepare(
    `SELECT r.id AS rulingId, r.asset_id AS assetId, a.name, a.ticker, a.class AS registeredClass, r.class AS section, r.status, r.code, r.confidence,
       r.deciding_check AS decidingCheck, r.deciding_question AS decidingQuestion, r.review_type AS reviewType, r.briefing, r.created_at AS createdAt,
       p.what, p.why, p.how, p.know
     FROM rulings r JOIN assets a ON a.id = r.asset_id LEFT JOIN public_fields p ON p.ruling_id = r.id WHERE r.id = ?`,
  ).bind(id).first<Record<string, any>>();
  if (!r) return null;
  const { what, why, how, know, briefing, ...head } = r;
  const answers = (await db.prepare("SELECT check_id AS checkId, question, answer, evidence, source_url AS sourceUrl, accessed_at AS accessedAt FROM ruling_checks WHERE ruling_id = ? ORDER BY check_id").bind(id).all()).results;
  const networks = (await db.prepare("SELECT network, address FROM network_addresses WHERE ruling_id = ? ORDER BY network, address").bind(id).all()).results;
  const published = await db.prepare(
    `SELECT p.status, p.code FROM rulings p JOIN signatures s ON s.ruling_id = p.id AND s.role IN ('approved', 'standing')
     WHERE p.asset_id = ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = p.id AND e.type = 'Return') ORDER BY s.at DESC LIMIT 1`,
  ).bind(r.assetId).first();
  const earlier = (await db.prepare("SELECT verdict, summary, problems, at FROM draft_checks WHERE asset_id = ? ORDER BY at DESC LIMIT 3").bind(r.assetId)
    .all<{ verdict: string; summary: string; problems: string; at: string }>()).results.map((d) => ({ ...d, problems: json(d.problems) }));
  return { ...head, publishedRuling: published, scholarInstruction: await instruction(db, r.assetId), briefing: json(briefing), publicFields: { what, why, how, know }, networks, answers, earlierChecks: earlier };
}

const page = (u: string) => u.trim().replace(/[#?].*$/, "").replace(/\/$/, "").toLowerCase();

/** Records the Checker's verdict on one draft; a returned draft goes back to the AI Analyst's redraft list. */
export async function recordCheck(db: D1Database, id: string, b: { verdict?: unknown; summary?: unknown; problems?: unknown; opened?: unknown }): Promise<{ verdict: Verdict; reason?: string }> {
  if (b.verdict !== "passed" && b.verdict !== "returned" && b.verdict !== "attention") throw new Refused("verdict must be passed, returned or attention");
  const summary = typeof b.summary === "string" ? b.summary.trim() : "";
  if (summary.length < 20 || summary.length > 600) throw new Refused("summary is required: one to three plain sentences for the Scholar (20 to 600 characters)");
  if (b.problems !== undefined && !Array.isArray(b.problems)) throw new Refused("problems must be a list: [{where, problem, sourceUrl}]");
  const problems = ((b.problems ?? []) as Partial<Problem>[]).map((p) => ({
    where: String(p?.where ?? "").trim(), problem: String(p?.problem ?? "").trim(), ...(p?.sourceUrl ? { sourceUrl: String(p.sourceUrl).trim() } : {}),
  }));
  if (problems.some((p) => !p.where || p.problem.length < 15)) throw new Refused("Each problem needs `where` (a check id, \"briefing\", \"summary\", \"networks\" or \"identity\") and `problem`, a full sentence");
  if (b.verdict === "passed" && problems.length) throw new Refused("A draft with problems cannot pass: use returned, or attention");
  if (b.verdict !== "passed" && !problems.length) throw new Refused(`"${b.verdict}" needs at least one problem`);
  if (!Array.isArray(b.opened) || b.opened.some((u) => typeof u !== "string")) throw new Refused("opened is required: the list of the draft's source pages you opened");
  const opened = [...new Set((b.opened as string[]).map((u) => u.trim()).filter(Boolean))];

  const r = await getRuling(db, id);
  await assertOpen(db, r);
  if (await db.prepare("SELECT 1 FROM draft_checks WHERE ruling_id = ?").bind(id).first()) throw new Refused("This draft has already been checked");
  const cited = new Set((await db.prepare("SELECT DISTINCT source_url AS u FROM ruling_checks WHERE ruling_id = ? AND source_url LIKE 'http%'").bind(id).all<{ u: string }>()).results.map((x) => page(x.u)));
  const read = new Set(opened.map(page).filter((u) => cited.has(u))).size;
  if (b.verdict === "passed" && read < Math.min(2, cited.size))
    throw new Refused(`A draft passes only after you open its sources: at least ${Math.min(2, cited.size)} of the pages it cites must be in opened (found ${read})`);

  let verdict: Verdict = b.verdict;
  let reason: string | undefined;
  const last = await instruction(db, r.asset_id);
  if (verdict === "returned") {
    // A return would leave the question on the Scholar's desk with no draft behind it.
    if (await db.prepare("SELECT 1 FROM questions WHERE answer IS NULL AND (asset_id = ? OR ruling_id = ?) LIMIT 1").bind(r.asset_id, id).first()) {
      verdict = "attention"; reason = "A question on this token is waiting for the Scholar, so the draft stays with him, with your problems shown.";
    } else {
      const n = (await db.prepare(
        `SELECT COUNT(*) AS n FROM draft_checks WHERE asset_id = ?1 AND verdict = 'returned' AND at > COALESCE(?2, '')
           AND at > COALESCE((SELECT MAX(s.at) FROM signatures s JOIN rulings x ON x.id = s.ruling_id WHERE x.asset_id = ?1), '')`,
      ).bind(r.asset_id, last?.at ?? null).first<{ n: number }>())!.n;
      if (n >= MAX_RETURNS) { verdict = "attention"; reason = `This token has already been returned ${n} times, so the draft goes to the Scholar with your problems shown.`; }
    }
  }
  const at = new Date().toISOString();
  const note = `${summary} ${problems.map((p) => `[${p.where}] ${p.problem}${p.sourceUrl ? ` (${p.sourceUrl})` : ""}`).join(" ")}`
    + (last ? ` The Scholar's latest instruction on this token still applies: "${last.answer}"` : "");
  await db.batch([
    db.prepare("INSERT INTO draft_checks (ruling_id, asset_id, verdict, summary, problems, opened, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, r.asset_id, verdict, summary, JSON.stringify(problems), JSON.stringify(opened), at),
    ...(verdict === "returned" ? [
      db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Return', ?, ?)").bind(r.asset_id, id, at, `By the Checker: ${summary}`),
      db.prepare(`INSERT INTO questions (id, asset_id, ruling_id, question, answer, answered_at, applied) VALUES (?, ?, ?, '${CHECKER_RETURN}: redraft this token, correcting these problems.', ?, ?, 0)`)
        .bind(crypto.randomUUID(), r.asset_id, id, note, at),
    ] : []),
  ]);
  return { verdict, ...(reason ? { reason } : {}) };
}
