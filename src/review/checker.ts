/**
 * The Checker: a second AI, in its own nightly run, that opens the sources of each waiting draft and confirms that they
 * support it (agreed with the Scholar on 19 December 2026). It may send a faulty draft back to the AI Analyst without
 * asking him. It never approves a draft, never changes a result, and never touches a published ruling. One exception,
 * the Scholar's decision of 25 December 2026: a re-review that changes only the public text is confirmed under his
 * standing approval once it passes here.
 * Since 20 December 2026 it also tests each question with its finished answers, and each copy check, so that he comes last.
 */
import { assertOpen, getRuling, Refused, standingConfirm } from "./approve";
import { recordChanges } from "./published";
import { FINISHED_OPEN, type FinishedAnswer } from "./answers";

/** Starts the question that carries the Checker's note. It is not an answer of the Scholar and can never be cited as one. */
export const CHECKER_RETURN = "Returned by the Checker";
/** After this many Checker returns of a token with no decision by the Scholar in between, the draft goes to him instead. */
export const MAX_RETURNS = 2;
/** Who returned a copy check, in the record of copy decisions. */
export const CHECKER_NAME = "The Checker";
export const CHECK_BATCH = 40;
export const COPY_BATCH = 15;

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
      AND (q.ruling_id = r.id OR (q.ruling_id IS NULL AND q.asset_id = r.asset_id)) AND q.answered_at > r.created_at)
    AND NOT ${FINISHED_OPEN("r.asset_id")}`;

/** Questions with finished answers, and copy checks, that wait for the Scholar and have not been looked at. */
const UNCHECKED_QUESTIONS = `FROM questions q JOIN question_drafts d ON d.question_id = q.id JOIN assets a ON a.id = q.asset_id
  WHERE q.answer IS NULL AND NOT EXISTS (SELECT 1 FROM question_checks k WHERE k.question_id = q.id)`;
const UNCHECKED_COPIES = `FROM copy_checks k JOIN copies c ON c.id = k.copy_id JOIN assets a ON a.id = c.original_asset_id
  WHERE NOT EXISTS (SELECT 1 FROM copy_decisions d WHERE d.check_id = k.id) AND NOT EXISTS (SELECT 1 FROM copy_reviews v WHERE v.check_id = k.id)`;

export const uncheckedQuestions = async (db: D1Database, limit = CHECK_BATCH) =>
  (await db.prepare(`SELECT q.id AS questionId, q.asset_id AS assetId, a.name, a.ticker, q.question, q.created_at AS createdAt ${UNCHECKED_QUESTIONS} ORDER BY q.created_at, q.rowid LIMIT ?`)
    .bind(limit).all<{ questionId: string; assetId: string; name: string; ticker: string; question: string; createdAt: string }>()).results;
export const uncheckedCopies = async (db: D1Database, limit = COPY_BATCH) =>
  (await db.prepare(`SELECT k.id AS checkId, k.copy_id AS copyId, c.name, c.ticker, a.name AS originalName, c.original_asset_id AS originalAssetId, k.created_at AS createdAt ${UNCHECKED_COPIES} ORDER BY k.created_at, k.rowid LIMIT ?`)
    .bind(limit).all<{ checkId: string; copyId: string; name: string; ticker: string; originalName: string; originalAssetId: string; createdAt: string }>()).results;

export const uncheckedDrafts = async (db: D1Database, limit = CHECK_BATCH) =>
  (await db.prepare(`SELECT r.id AS rulingId, r.asset_id AS assetId, a.name, a.ticker, r.status, r.code, r.created_at AS createdAt ${UNCHECKED} ORDER BY r.created_at, r.rowid LIMIT ?`)
    .bind(limit).all<{ rulingId: string; assetId: string; name: string; ticker: string; createdAt: string }>()).results;

/** How many drafts, questions and copy checks wait for the Checker, and since when the oldest has. One query. */
export const uncheckedCount = async (db: D1Database) =>
  (await db.prepare(`SELECT COUNT(*) AS n, MIN(at) AS oldest FROM (
    SELECT r.created_at AS at ${UNCHECKED} UNION ALL SELECT q.created_at ${UNCHECKED_QUESTIONS} UNION ALL SELECT k.created_at ${UNCHECKED_COPIES})`)
    .first<{ n: number; oldest: string | null }>())!;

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
    `SELECT p.status, p.code, t.what, t.why, t.how, t.know FROM rulings p JOIN signatures s ON s.ruling_id = p.id AND s.role IN ('approved', 'standing') LEFT JOIN public_fields t ON t.ruling_id = p.id
     WHERE p.asset_id = ? AND p.id != ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = p.id AND e.type = 'Return') ORDER BY s.at DESC LIMIT 1`,
  ).bind(r.assetId, id).first();
  const changed = (await recordChanges(db, [id])).get(id);
  const earlier = (await db.prepare("SELECT verdict, summary, problems, at FROM draft_checks WHERE asset_id = ? ORDER BY at DESC LIMIT 3").bind(r.assetId)
    .all<{ verdict: string; summary: string; problems: string; at: string }>()).results.map((d) => ({ ...d, problems: json(d.problems) }));
  return { ...head, publishedRuling: published, changedFacts: changed?.facts ?? [], textChanged: changed?.text ?? false, scholarInstruction: await instruction(db, r.assetId), briefing: json(briefing), publicFields: { what, why, how, know }, networks, answers, earlierChecks: earlier };
}

const page = (u: string) => u.trim().replace(/[#?].*$/, "").replace(/\/$/, "").toLowerCase();

type VerdictBody = { verdict?: unknown; summary?: unknown; problems?: unknown; opened?: unknown };

/** Checks the form of a verdict, whatever it is about. */
function verdictOf(b: VerdictBody) {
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
  return { verdict: b.verdict as Verdict, summary, problems, opened };
}

/** A pass means the sources were read: at least two of the pages it rests on (all of them when there are fewer). */
function assertOpened(opened: string[], cited: string[], what: string) {
  const pages = new Set(cited.map(page));
  const read = new Set(opened.map(page).filter((u) => pages.has(u))).size;
  if (read < Math.min(2, pages.size))
    throw new Refused(`A ${what} passes only after you open its sources: at least ${Math.min(2, pages.size)} of the pages it cites must be in opened (found ${read})`);
}

/** How often the Checker has returned a token, drafts and questions together, since the Scholar last decided anything on it. */
const returnsSince = async (db: D1Database, assetId: string, instructed: string | null) =>
  (await db.prepare(
    `SELECT COUNT(*) AS n FROM (SELECT at FROM draft_checks WHERE asset_id = ?1 AND verdict = 'returned' UNION ALL SELECT at FROM question_checks WHERE asset_id = ?1 AND verdict = 'returned')
     WHERE at > COALESCE(?2, '') AND at > COALESCE((SELECT MAX(s.at) FROM signatures s JOIN rulings x ON x.id = s.ruling_id WHERE x.asset_id = ?1), '')`,
  ).bind(assetId, instructed).first<{ n: number }>())!.n;

const noteOf = (summary: string, problems: Problem[], instruction?: string) =>
  `${summary} ${problems.map((p) => `[${p.where}] ${p.problem}${p.sourceUrl ? ` (${p.sourceUrl})` : ""}`).join(" ")}`
    + (instruction ? ` The Scholar's latest instruction on this token still applies: "${instruction}"` : "");

/** Records the Checker's verdict on one draft; a returned draft goes back to the AI Analyst's redraft list. */
export async function recordCheck(db: D1Database, id: string, b: VerdictBody): Promise<{ verdict: Verdict; reason?: string; published?: boolean }> {
  const { summary, problems, opened } = verdictOf(b);
  const r = await getRuling(db, id);
  await assertOpen(db, r);
  if (await db.prepare("SELECT 1 FROM draft_checks WHERE ruling_id = ?").bind(id).first()) throw new Refused("This draft has already been checked");
  const cited = (await db.prepare("SELECT DISTINCT source_url AS u FROM ruling_checks WHERE ruling_id = ? AND source_url LIKE 'http%'").bind(id).all<{ u: string }>()).results.map((x) => x.u);
  if (b.verdict === "passed") assertOpened(opened, cited, "draft");

  let verdict = b.verdict as Verdict;
  let reason: string | undefined;
  const last = await instruction(db, r.asset_id);
  if (verdict === "returned") {
    // A return would leave the question on the Scholar's desk with no draft behind it.
    if (await db.prepare("SELECT 1 FROM questions WHERE answer IS NULL AND (asset_id = ? OR ruling_id = ?) LIMIT 1").bind(r.asset_id, id).first()) {
      verdict = "attention"; reason = "A question on this token is waiting for the Scholar, so the draft stays with him, with your problems shown.";
    } else {
      const n = await returnsSince(db, r.asset_id, last?.at ?? null);
      if (n >= MAX_RETURNS) { verdict = "attention"; reason = `This token has already been returned ${n} times, so the draft goes to the Scholar with your problems shown.`; }
    }
  }
  const at = new Date().toISOString();
  const note = noteOf(summary, problems, last?.answer);
  await db.batch([
    db.prepare("INSERT INTO draft_checks (ruling_id, asset_id, verdict, summary, problems, opened, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, r.asset_id, verdict, summary, JSON.stringify(problems), JSON.stringify(opened), at),
    ...(verdict === "returned" ? [
      db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Return', ?, ?)").bind(r.asset_id, id, at, `By the Checker: ${summary}`),
      db.prepare(`INSERT INTO questions (id, asset_id, ruling_id, question, answer, answered_at, applied) VALUES (?, ?, ?, '${CHECKER_RETURN}: redraft this token, correcting these problems.', ?, ?, 0)`)
        .bind(crypto.randomUUID(), r.asset_id, id, note, at),
    ] : []),
  ]);
  // An unchanged re-review with new text waited only for this pass. Anything else stays with the Scholar.
  let published: boolean | undefined;
  if (verdict === "passed" && r.review_type === "Re-review") {
    // The Checker reports which of the two happened, so the answer says it plainly.
    try { await standingConfirm(db, id); published = true; }
    catch (e) { if (!(e instanceof Refused)) throw e; published = false; reason = `Not published, it waits for the Scholar: ${e.message}`; }
  }
  return { verdict, ...(reason ? { reason } : {}), ...(published === undefined ? {} : { published }) };
}

/** Everything the Checker needs to test one question: what the Scholar will see, the research behind it, and each finished answer. */
export async function questionForCheck(db: D1Database, id: string) {
  const q = await db.prepare(`SELECT q.id AS questionId, q.asset_id AS assetId, a.name, a.ticker, a.class AS registeredClass, q.question, q.context, q.created_at AS createdAt, d.body, d.options
    FROM questions q JOIN question_drafts d ON d.question_id = q.id JOIN assets a ON a.id = q.asset_id WHERE q.id = ?`).bind(id).first<Record<string, any>>();
  if (!q) return null;
  const { body, options, context, ...head } = q;
  const { supersedes: _, publicFields, assetId: __, ...draft } = json(body) ?? {};
  return {
    ...head, background: json(context), draft: { ...draft, what: publicFields?.what ?? null },
    options: ((json(options) ?? []) as FinishedAnswer[]).map(({ change, ...shown }) => ({ ...shown, answers: change.answers, section: change.section, reasoning: change.reasoning })),
    scholarInstruction: await instruction(db, q.assetId),
  };
}

/** Records the Checker's verdict on a question. A returned question closes and goes back to the AI Analyst; the Scholar never sees it. */
export async function recordQuestionCheck(db: D1Database, id: string, b: VerdictBody): Promise<{ verdict: Verdict; reason?: string }> {
  const given = verdictOf(b);
  const { summary, problems, opened } = given;
  const q = await db.prepare("SELECT q.asset_id, q.question, q.context, q.answer, d.body FROM questions q JOIN question_drafts d ON d.question_id = q.id WHERE q.id = ?")
    .bind(id).first<{ asset_id: string; question: string; context: string | null; answer: string | null; body: string }>();
  if (!q) throw new Refused(`Question ${id} not found, or it has no finished answers`);
  if (q.answer !== null) throw new Refused("This question has already been answered");
  if (await db.prepare("SELECT 1 FROM question_checks WHERE question_id = ?").bind(id).first()) throw new Refused("This question has already been checked");
  const bg = (json(q.context) ?? {}) as { facts?: { source?: string }[]; places?: { url?: string }[] };
  const evidence = (json(q.body)?.evidence ?? {}) as Record<string, { sourceUrl?: string }>;
  const cited = [...(bg.facts ?? []).map((f) => f.source), ...(bg.places ?? []).map((p) => p.url), ...Object.values(evidence).map((e) => e?.sourceUrl)]
    .filter((u): u is string => typeof u === "string" && /^https?:/i.test(u));
  if (given.verdict === "passed") assertOpened(opened, cited, "question");
  let { verdict } = given;
  let reason: string | undefined;
  const last = await instruction(db, q.asset_id);
  if (verdict === "returned") {
    const n = await returnsSince(db, q.asset_id, last?.at ?? null);
    if (n >= MAX_RETURNS) { verdict = "attention"; reason = `This token has already been returned ${n} times, so the question goes to the Scholar with your problems shown.`; }
  }
  const at = new Date().toISOString();
  await db.batch([
    db.prepare("INSERT INTO question_checks (question_id, asset_id, question, verdict, summary, problems, opened, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, q.asset_id, q.question, verdict, summary, JSON.stringify(problems), JSON.stringify(opened), at),
    // Reworded, so that the Checker's note is never taken for an answer of the Scholar. The question as asked is kept above.
    ...(verdict === "returned" ? [db.prepare(`UPDATE questions SET question = '${CHECKER_RETURN}: prepare this question again, correcting these problems.', answer = ?, answered_at = ?, applied = 0 WHERE id = ? AND answer IS NULL`)
      .bind(`You asked: "${q.question}" ${noteOf(summary, problems, last?.answer)}`, at, id)] : []),
  ]);
  return { verdict, ...(reason ? { reason } : {}) };
}

/** One copy check in full, with the original's result and earlier decisions. */
export async function copyForCheck(db: D1Database, id: string) {
  const k = await db.prepare(
    `SELECT k.id AS checkId, k.copy_id AS copyId, c.name, c.ticker, CASE WHEN c.is_native = 1 THEN 'native' ELSE c.kind END AS kind, c.original_asset_id AS originalAssetId,
       a.name AS originalName, a.ticker AS originalTicker, k.backing_held_by AS backingHeldBy, k.backing_name AS backingName, k.backing_verifiable AS backingVerifiable,
       k.added_feature AS addedFeature, k.chain_ids, k.addresses, k.summary, k.evidence, k.created_at AS createdAt
     FROM copy_checks k JOIN copies c ON c.id = k.copy_id JOIN assets a ON a.id = c.original_asset_id WHERE k.id = ?`).bind(id).first<Record<string, any>>();
  if (!k) return null;
  const { chain_ids, addresses, evidence, ...head } = k;
  const earlier = (await db.prepare("SELECT decision, note, by_whom AS by, at FROM copy_decisions WHERE copy_id = ? ORDER BY id DESC LIMIT 3").bind(k.copyId).all()).results;
  return { ...head, chainIds: json(chain_ids), addresses: json(addresses), evidence: json(evidence), earlierDecisions: earlier };
}

/** Records the Checker's verdict on a copy check. A returned one goes back to the AI Analyst as if the Scholar had returned it. */
export async function recordCopyCheck(db: D1Database, id: string, b: VerdictBody): Promise<{ verdict: Verdict; reason?: string }> {
  const given = verdictOf(b);
  const { summary, problems, opened } = given;
  const k = await db.prepare(`SELECT k.copy_id, k.evidence, EXISTS (SELECT 1 FROM copy_decisions d WHERE d.check_id = k.id) AS decided,
      EXISTS (SELECT 1 FROM copy_reviews v WHERE v.check_id = k.id) AS seen,
      (SELECT COUNT(*) FROM copy_reviews v WHERE v.copy_id = k.copy_id AND v.verdict = 'returned'
         AND v.at > COALESCE((SELECT MAX(d.at) FROM copy_decisions d WHERE d.copy_id = k.copy_id AND d.by_whom != '${CHECKER_NAME}'), '')) AS returns
    FROM copy_checks k WHERE k.id = ?`).bind(id).first<{ copy_id: string; evidence: string; decided: number; seen: number; returns: number }>();
  if (!k) throw new Refused(`No copy check ${id}`);
  if (k.decided) throw new Refused("This copy check has already been decided");
  if (k.seen) throw new Refused("This copy check has already been checked");
  if (given.verdict === "passed") assertOpened(opened, ((json(k.evidence) ?? []) as { sourceUrl: string }[]).map((e) => e.sourceUrl), "copy check");
  let { verdict } = given;
  let reason: string | undefined;
  if (verdict === "returned" && k.returns >= MAX_RETURNS) { verdict = "attention"; reason = `This copy has already been returned ${k.returns} times, so it goes to the Scholar with your problems shown.`; }
  const at = new Date().toISOString();
  await db.batch([
    db.prepare("INSERT INTO copy_reviews (check_id, copy_id, verdict, summary, problems, opened, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, k.copy_id, verdict, summary, JSON.stringify(problems), JSON.stringify(opened), at),
    ...(verdict === "returned" ? [db.prepare("INSERT INTO copy_decisions (check_id, copy_id, decision, note, by_whom, at) VALUES (?, ?, 'returned', ?, ?, ?)")
      .bind(id, k.copy_id, `By the Checker: ${noteOf(summary, problems)}`, CHECKER_NAME, at)] : []),
  ]);
  return { verdict, ...(reason ? { reason } : {}) };
}
