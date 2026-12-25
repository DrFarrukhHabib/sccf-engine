import { Hono } from "hono";
import playbook from "../../docs/analyst-playbook.md";
import { loadCatalog } from "../catalog/load";
import { fetchListings, type Listing } from "../market/cmc";
import { Refused, standingConfirm } from "../review/approve";
import { draftContext, evaluateDraft, linkCopy, storeDraft, type DraftBody } from "../review/draft";
import { finishedQuestion, prepareAnswers } from "../review/answers";
import type { Bindings } from "../index";
import { backfillList } from "../backfill";
import { weeklyReport } from "../report";
import { fastLane, MATCHES, RANKS } from "../waves";
import { linkQueue, proposeLink } from "../wraplinks";
import { namesToken, wrongToken } from "../identity";
import { Conflict, copyQueue, recordSurvey, submitCopyCheck, validateCopy, type CopySubmission } from "../copies";

// New tokens per run: 10 since 22 December 2026 (Scholar's decision), so the Checker can keep up. Re-reviews stay at 15.
const BATCH = 10;
const RE_REVIEWS = 15;
/** Older approved rulings re-reviewed per run to complete the standard record. */
const BACKFILL = 10;
/** Analysts may log these; approvals and returns come only from the review desk. */
const ANALYST_EVENTS = ["First", "Re-review", "Trigger", "Migration", "Note"];

export async function sameKey(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  const [p, q] = [new Uint8Array(x), new Uint8Array(y)];
  let diff = 0;
  for (let i = 0; i < p.length; i++) diff |= p[i] ^ q[i];
  return diff === 0;
}

const fail = (msg: string) => ({ error: msg });

export const analyst = new Hono<{ Bindings: Bindings }>();

analyst.use("*", async (c, next) => {
  const given = c.req.header("Authorization")?.replace(/^Bearer /, "") ?? "";
  if (!c.env.ANALYST_KEY || !(await sameKey(given, c.env.ANALYST_KEY))) return c.json(fail("Unauthorized"), 401);
  await next();
  // Nothing the analyst reads may be served from a stored copy: its work list changes after every approval.
  c.header("Cache-Control", "no-store");
  // Every accepted call is a check-in. Reads are recorded separately, so the self-check can tell when the AI Analyst
  // is submitting work but its reads of the work list never reach the engine.
  // Reading the playbook is not one: it would hide a run that stopped right after it.
  if (c.res.status < 400 && !c.req.path.endsWith("/playbook")) {
    try { await seen(c.env.DB, c.req.method === "GET"); } catch { /* the check-in never blocks the answer */ }
  }
});

/** A refused draft is logged on its token, so the weekly report shows what the analyst got wrong. */
for (const path of ["/drafts", "/questions"]) analyst.use(path, async (c, next) => {
  await next();
  if (c.req.method !== "POST" || c.res.status !== 422) return;
  try {
    const b = await c.req.json<{ assetId?: string }>();
    const { error } = (await c.res.clone().json()) as { error?: string };
    const asset = b.assetId && (await c.env.DB.prepare("SELECT id FROM assets WHERE id = ?").bind(b.assetId).first());
    if (asset) await c.env.DB.prepare("INSERT INTO events (asset_id, type, at, detail) VALUES (?, 'Refused', ?, ?)")
      .bind(b.assetId, new Date().toISOString(), error ?? "refused").run();
  } catch { /* logging never blocks the answer */ }
});

/** The AI Analyst's instructions, as deployed. Behind the key, so the repository need not be public. */
analyst.get("/playbook", (c) => c.text(playbook));

/** The live check questions, so the analyst answers exactly what the engine derives from. `?section=ZERO,FIAT` narrows it. */
analyst.get("/catalog", async (c) => {
  const catalog = await loadCatalog(c.env.DB, "1.0");
  const wanted = c.req.query("section")?.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const sections: Record<string, { id: string; type: string; question: string; ifYes: string | null; ifNotFound: string | null; judgment: boolean }[]> = {};
  for (const [key, checks] of Object.entries(catalog.sections)) {
    if (wanted && !wanted.includes(key)) continue;
    sections[key] = checks.map(({ id, type, question, ifYes, ifNotFound, judgment }) => ({ id, type, question, ifYes, ifNotFound, judgment }));
  }
  return c.json({ version: catalog.version, sections });
});

/** Records when the AI Analyst last checked in (any call), and when it last read from the engine (a GET). One query. */
const seen = (db: D1Database, read: boolean) => {
  const at = new Date().toISOString();
  return db.batch([
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('analyst_seen', ?)").bind(at),
    ...(read ? [db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('analyst_read', ?)").bind(at)] : []),
  ]);
};

/**
 * A note or answer (alias q) is settled once the Scholar approves a ruling of the token after it: nothing is left to redraft.
 * MindWaveDAO, 22 Dec 2026: returned by the Checker at 04:45, then approved by him, then redrafted because /answers still listed the note.
 */
export const SETTLED = `EXISTS (SELECT 1 FROM rulings sr JOIN signatures ss ON ss.ruling_id = sr.id AND ss.role = 'approved'
      WHERE sr.asset_id = q.asset_id AND ss.at > q.answered_at)`;

/**
 * Tokens the Scholar returned or reopened, or the Checker returned, that still have no newer draft. They stay on this list until a new
 * draft arrives, even if the answer was marked applied without one.
 */
export const REDRAFTS_SQL = `SELECT q.id AS questionId, q.asset_id AS assetId, a.name, a.ticker, q.answer AS note, q.answered_at AS answeredAt,
    (SELECT r.id FROM rulings r WHERE r.asset_id = q.asset_id ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1) AS supersedes
  FROM questions q JOIN assets a ON a.id = q.asset_id
  WHERE q.answer IS NOT NULL AND (q.question LIKE 'Returned by the Scholar%' OR q.question LIKE 'Reopened by the Scholar%' OR q.question LIKE 'Returned by the Checker%')
    AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.asset_id = q.asset_id AND n.created_at > q.answered_at)
    AND NOT EXISTS (SELECT 1 FROM questions w WHERE w.asset_id = q.asset_id AND w.answer IS NULL) -- already asked about
    AND NOT ${SETTLED}
  ORDER BY q.answered_at`;

analyst.get("/queue", async (c) => {
  const db = c.env.DB;
  const redrafts = await db.prepare(REDRAFTS_SQL).all();
  // Order: the Scholar's token requests, the fast lane, then the frozen wave by rank (registered tokens first, then new ones).
  const requests = await db.prepare("SELECT id, text, at FROM requests WHERE type = 'scholar-token' AND status = 'open' ORDER BY at").all();
  const lane = await fastLane(db, BATCH);
  const firstReviews = await db
    .prepare(
      `WITH ${RANKS}
       SELECT id, name, ticker, class, (SELECT MIN(k.rank) FROM ranks k WHERE ${MATCHES("k", "assets")}) AS market_rank
       FROM assets WHERE id NOT IN (SELECT asset_id FROM rulings)
         AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.asset_id = assets.id AND q.answer IS NULL) -- waiting for the Scholar
       ORDER BY market_rank IS NULL, market_rank, id LIMIT ?`,
    )
    .bind(BATCH).all();
  const reReviews = await db
    .prepare(
      // A token whose re-review draft is already waiting on the desk is left out, so it is not researched again every night.
      `SELECT a.id, a.name, a.ticker, a.class, a.next_review FROM assets a
       WHERE a.next_review IS NOT NULL AND a.next_review <= date('now', '+30 days')
         AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.asset_id = a.id AND q.answer IS NULL)
         AND NOT EXISTS (SELECT 1 FROM rulings d WHERE d.asset_id = a.id
           AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = d.id AND s.role IN ('approved', 'standing'))
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = d.id AND e.type = 'Return')
           AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = d.id))
       ORDER BY a.next_review, a.id LIMIT ?`,
    )
    .bind(RE_REVIEWS).all();
  const unlisted = await db
    .prepare(
      `WITH ${RANKS}
       SELECT k.cmc_id, k.symbol, k.name, k.rank FROM ranks k
       WHERE NOT EXISTS (SELECT 1 FROM assets a WHERE ${MATCHES("k", "a")})
       ORDER BY k.rank LIMIT ?`,
    )
    .bind(BATCH).all();
  const backfill = await backfillList(db, BACKFILL);
  const copies = await copyQueue(db);
  const wrapLinks = await linkQueue(db);
  return c.json({ redrafts: redrafts.results, requests: requests.results, fastLane: lane, firstReviews: firstReviews.results, reReviews: reReviews.results, unlisted: unlisted.results, backfill, copies, wrapLinks });
});

/** The week's work in numbers, for the weekly check-in. */
analyst.get("/report", async (c) => c.json(await weeklyReport(c.env.DB, c.req.query("days"))));

analyst.post("/drafts", async (c) => {
  const db = c.env.DB;
  const b = await c.req.json<DraftBody>();
  try {
    if (b?.assetId && await finishedQuestion(db, b.assetId))
      throw new Conflict(`A question on ${b.assetId} with finished answers is already waiting: the Scholar's choice becomes the ruling. Go on to another token.`);
    const ctx = await draftContext(db, b);
    const now = new Date().toISOString(), id = crypto.randomUUID();
    const ev = await evaluateDraft(db, ctx, b, now);
    await db.batch(storeDraft(db, ctx, b, ev, id, now));
    await linkCopy(db, b);
    // An unchanged re-review is confirmed under the Scholar's standing approval (his decision of 10 December 2026);
    // anything else stays on the desk, and the reason is returned.
    let standing: { confirmed: boolean; reason?: string } | undefined;
    if (ctx.reviewType === "Re-review") {
      try { await standingConfirm(db, id); standing = { confirmed: true }; }
      catch (e) { if (e instanceof Refused) standing = { confirmed: false, reason: e.message }; else throw e; }
    }
    return c.json({ rulingId: id, ...ev.outcome, ...(standing ? { standing } : {}) }, 201);
  } catch (e) {
    if (e instanceof Conflict) return c.json(fail(e.message), 409);
    if (e instanceof Refused) return c.json(fail(e.message), 422);
    throw e;
  }
});

/** Checks that a token and ruling named in a request exist and belong together; returns what is wrong, or null. */
async function unknownRefs(db: D1Database, assetId: unknown, rulingId: unknown, assetRequired: boolean): Promise<string | null> {
  if (assetId === undefined || assetId === null || assetId === "") {
    if (assetRequired) return "assetId is required";
  } else if (typeof assetId !== "string" || !(await db.prepare("SELECT 1 FROM assets WHERE id = ?").bind(assetId).first())) {
    return `Unknown asset ${String(assetId)}`;
  }
  if (rulingId !== undefined && rulingId !== null && rulingId !== "") {
    const r = typeof rulingId === "string" ? await db.prepare("SELECT asset_id FROM rulings WHERE id = ?").bind(rulingId).first<{ asset_id: string }>() : null;
    if (!r) return `Unknown ruling ${String(rulingId)}`;
    if (assetId && r.asset_id !== assetId) return `Ruling ${String(rulingId)} belongs to ${r.asset_id}, not ${String(assetId)}`;
  }
  return null;
}

const WEB_PAGE = /^https?:\/\/[^\s"'<>]+$/i;

analyst.post("/questions", async (c) => {
  const b = await c.req.json<{
    assetId?: string; rulingId?: string; question?: string; about?: string;
    facts?: { text?: string; source?: string }[]; notFound?: string[]; options?: unknown[]; draft?: unknown; noRuling?: string;
    rule?: { checkId?: string; explanation?: string }; places?: { label?: string; url?: string; lookFor?: string }[];
  }>();
  const question = b.question?.trim() ?? "";
  if (!question) return c.json(fail("A question is required"), 422);
  if (question.length > 300)
    return c.json(fail("Keep the question to one short sentence of at most 300 characters; put the background in about, facts and notFound"), 422);
  const about = b.about?.trim() ?? "";
  if (!about) return c.json(fail("about is required: two or three plain sentences on what the token or project is"), 422);
  const facts = (Array.isArray(b.facts) ? b.facts : [])
    .filter((f) => f?.text?.trim())
    .map((f) => ({ text: f.text!.trim(), ...(f.source?.trim() ? { source: f.source.trim() } : {}) }));
  if (facts.length === 0) return c.json(fail("facts is required: at least one fact found, each {text, source}"), 422);
  // The Scholar opens the pages himself before deciding, so every fact and every place to check must have one.
  if (facts.some((f) => !WEB_PAGE.test(f.source ?? ""))) return c.json(fail("Every fact needs its `source`: the full web address (https://…) of the page that shows it. What has no page belongs in notFound"), 422);
  const explanation = typeof b.rule?.explanation === "string" ? b.rule.explanation.trim() : "";
  if (explanation.length < 30)
    return c.json(fail("rule is required: {checkId, explanation}. `explanation` says in one to three plain sentences what the rulebook says on this point and why this question decides the result; the Scholar does not have the rulebook in front of him"), 422);
  const checkId = b.rule?.checkId?.trim();
  const check = checkId ? Object.values((await loadCatalog(c.env.DB, "1.0")).sections).flat().find((x) => x.id === checkId) : undefined;
  if (checkId && !check) return c.json(fail(`rule.checkId ${checkId} is not a question in the rulebook; see GET /catalog`), 422);
  // The wording is kept with the question, so it stays what the rulebook said when he was asked.
  const rule = { ...(check ? { checkId: check.id, wording: check.question } : {}), explanation };
  const places = (Array.isArray(b.places) ? b.places : []).map((p) => ({ label: String(p?.label ?? "").trim(), url: String(p?.url ?? "").trim(), lookFor: String(p?.lookFor ?? "").trim() }));
  if (places.length < 1 || places.length > 5 || places.some((p) => !p.label || !WEB_PAGE.test(p.url) || p.lookFor.length < 10))
    return c.json(fail("places is required: one to five pages where the Scholar can check the point himself, each {label, url, lookFor}. `label` names the page (\"White paper\"), `url` is its full web address, `lookFor` says where to look on it and for what"), 422);
  const notFound = (Array.isArray(b.notFound) ? b.notFound : []).map((n) => String(n).trim()).filter(Boolean);
  // A question about a token comes with a finished ruling for each answer. Only a point that decides no ruling goes without.
  const finished = !!b.assetId && !b.noRuling?.trim();
  const labels = Array.isArray(b.options) ? b.options.map((o) => (typeof o === "string" ? o : String((o as { label?: unknown } | null)?.label ?? "")).trim()).filter(Boolean) : [];
  if (!finished && b.options && (labels.length < 2 || labels.length > 5)) return c.json(fail("Give 2 to 5 options, or none"), 422);
  const problem = await unknownRefs(c.env.DB, b.assetId, b.rulingId, false);
  if (problem) return c.json(fail(problem), 422);
  // A question filed under the wrong token would have the Scholar's answer applied to that token.
  if (b.assetId) {
    const a = (await c.env.DB.prepare("SELECT name, ticker FROM assets WHERE id = ?").bind(b.assetId).first<{ name: string; ticker: string }>())!;
    if (!namesToken(a, [question, about, ...facts.map((f) => f.text), ...labels])) return c.json(fail(wrongToken(b.assetId, a, "question")), 422);
    const codes = (question.match(/\b(H[12]|D[1-5]|R[1-57]|S1|[A-Z]{2,6}-\d+)\b/g) ?? []).filter((x) => !`${a.name} ${a.ticker}`.includes(x));
    if (codes.length) return c.json(fail(`Ask in plain words, without rulebook codes (${codes.join(", ")}). Codes belong in the options; the desk explains them there`), 422);
    // One question per token at a time: two could be answered differently.
    const asked = await c.env.DB.prepare("SELECT id, question FROM questions WHERE asset_id = ? AND answer IS NULL LIMIT 1").bind(b.assetId).first<{ id: string; question: string }>();
    if (asked) return c.json(fail(`A question on ${b.assetId} is already waiting for the Scholar (${asked.id}: "${asked.question}"). Do not ask again; go on to another token.`), 409);
  }
  const id = crypto.randomUUID();
  let answers: Awaited<ReturnType<typeof prepareAnswers>> | null = null;
  if (finished) {
    try { answers = await prepareAnswers(c.env.DB, id, b.assetId!, b.draft, b.options); }
    catch (e) {
      if (e instanceof Conflict) return c.json(fail(e.message), 409);
      if (e instanceof Refused) return c.json(fail(`${e.message} (A question that decides no ruling, such as a copy that does not exist, gives \`noRuling\`: the reason, instead of finished answers.)`), 422);
      throw e;
    }
  }
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO questions (id, asset_id, ruling_id, question, context, options_json) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, b.assetId ?? null, b.rulingId ?? null, question, JSON.stringify({ about, facts, notFound, rule, places }), labels.length ? JSON.stringify(labels) : null),
    ...(answers ? [answers.statement] : []),
  ]);
  // What each answer leads to, derived by the engine: the AI Analyst confirms that it is what it meant.
  return c.json({ id, ...(answers ? { answers: answers.finished.map(({ label, status, code, decidingCheck }) => ({ label, status, code, decidingCheck })) } : {}) }, 201);
});

/** Registers a token from the market list (`unlisted`) so it can be reviewed. Takes the next SCCF id. */
/** Find a registered token's SCCF id by name or ticker (e.g. the original token behind a wrapped copy). */
analyst.get("/assets", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 2) return c.json(fail("q must be at least 2 characters: a name or ticker"), 422);
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.name, a.ticker, a.class,
       EXISTS (SELECT 1 FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
               WHERE r.asset_id = a.id AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')) AS approved
     FROM assets a WHERE UPPER(a.ticker) = UPPER(?) OR a.name LIKE ? ORDER BY (UPPER(a.ticker) = UPPER(?)) DESC, a.id LIMIT 10`,
  ).bind(q, like, q).all<{ id: string; name: string; ticker: string; class: string; approved: number }>();
  return c.json(results.map((r) => ({ ...r, approved: r.approved === 1 })));
});

analyst.post("/assets", async (c) => {
  const db = c.env.DB;
  const b = await c.req.json<{ cmcId?: string; coingeckoId?: string; name?: string; ticker?: string; class?: string }>();
  if (!b.name?.trim() || !b.ticker?.trim() || !b.class?.trim()) return c.json(fail("name, ticker and class are required"), 422);
  const catalog = await loadCatalog(db, "1.0");
  const cls = b.class.trim().toUpperCase();
  if (!catalog.sections[cls] || cls === "ZERO") return c.json(fail(`Unknown class ${b.class}`), 422);
  const dup = await db.prepare(
    `SELECT id FROM assets WHERE (?1 IS NOT NULL AND cmc_id = ?1) OR (?2 IS NOT NULL AND coingecko_id = ?2)
       OR (UPPER(ticker) = UPPER(?3) AND UPPER(name) = UPPER(?4))`,
  ).bind(b.cmcId ? String(b.cmcId) : null, b.coingeckoId ?? null, b.ticker.trim(), b.name.trim()).first<{ id: string }>();
  if (dup) return c.json(fail(`Already registered as ${dup.id}`), 409);
  const last = await db.prepare("SELECT MAX(CAST(SUBSTR(id, 6) AS INTEGER)) AS n FROM assets WHERE id LIKE 'SCCF-%'").first<{ n: number | null }>();
  const id = `SCCF-${String((last?.n ?? 0) + 1).padStart(4, "0")}`;
  await db.prepare("INSERT INTO assets (id, cmc_id, coingecko_id, name, ticker, class) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, b.cmcId ? String(b.cmcId) : null, b.coingeckoId ?? null, b.name.trim(), b.ticker.trim(), cls).run();
  return c.json({ id }, 201);
});

/** A copy check (token identity): whether a bridged or wrapped token counts as its original asset. The Scholar decides. */
analyst.post("/copies", async (c) => {
  const checked = validateCopy(await c.req.json<CopySubmission>().catch(() => ({} as CopySubmission)));
  if ("error" in checked) return c.json(fail(checked.error), 422);
  try {
    const { copyId, checkId, status } = await submitCopyCheck(c.env.DB, checked.value);
    return c.json({ copyId, checkId }, status as 200 | 201);
  } catch (e) {
    if (e instanceof Conflict) return c.json(fail(e.message), 409);
    if (e instanceof Refused) return c.json(fail(e.message), 422);
    throw e;
  }
});

/** The copies already recorded for an asset, with their latest state, so a copy is never recorded twice. */
analyst.get("/copies", async (c) => {
  const assetId = c.req.query("assetId")?.trim();
  if (!assetId) return c.json(fail("assetId is required"), 422);
  const { results } = await c.env.DB.prepare(
    `SELECT c.id AS copyId, c.name, c.ticker, CASE WHEN c.is_native = 1 THEN 'native' ELSE c.kind END AS kind,
       (SELECT d.decision FROM copy_checks k LEFT JOIN copy_decisions d ON d.check_id = k.id WHERE k.copy_id = c.id ORDER BY k.created_at DESC LIMIT 1) AS latest
     FROM copies c WHERE c.original_asset_id = ? ORDER BY c.id`,
  ).bind(assetId).all<{ copyId: string; name: string; ticker: string; kind: string; latest: string | null }>();
  return c.json(results.map((r) => ({ ...r, latest: r.latest ?? "waiting" })));
});

/** Proposes the original of a wrapped token ruled before links were stored (`wrapLinks.unlinked`). The Scholar confirms. */
analyst.post("/wrap-links", async (c) => {
  try {
    const id = await proposeLink(c.env.DB, await c.req.json<Record<string, any>>().catch(() => ({})));
    return c.json({ id }, 201);
  } catch (e) {
    if (e instanceof Conflict) return c.json(fail(e.message), 409);
    if (e instanceof Refused) return c.json(fail(e.message), 422);
    throw e;
  }
});

/** Records that an asset's copies on the six swap chains were looked for (found may be 0). */
analyst.post("/copies/surveys", async (c) => {
  try {
    await recordSurvey(c.env.DB, await c.req.json<{ assetId?: string; found?: unknown; note?: string }>().catch(() => ({})));
  } catch (e) {
    if (e instanceof Refused) return c.json(fail(e.message), 422);
    throw e;
  }
  return c.json({ ok: true }, 201);
});

/** The Scholar's answers that the analyst has not yet acted on. */
analyst.get("/answers", async (c) => {
  // The token's name and ticker come with each answer, so the analyst can redraft it without another lookup.
  const { results } = await c.env.DB.prepare(
    `SELECT q.id, q.asset_id, a.name, a.ticker, q.ruling_id, q.question, q.context, q.answer, q.answered_at,
       (SELECT r.id FROM rulings r WHERE r.asset_id = q.asset_id ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1) AS latestRulingId
     FROM questions q LEFT JOIN assets a ON a.id = q.asset_id WHERE q.answer IS NOT NULL AND q.applied = 0 AND NOT ${SETTLED} ORDER BY q.answered_at`,
  ).all();
  return c.json(results);
});

analyst.post("/questions/:id/applied", async (c) => {
  const r = await c.env.DB.prepare("UPDATE questions SET applied = 1 WHERE id = ? AND answer IS NOT NULL").bind(c.req.param("id")).run();
  if (!r.meta.changes) return c.json(fail("No answered question with that id"), 422);
  return c.json({ ok: true });
});

analyst.post("/events", async (c) => {
  const b = await c.req.json<{ assetId: string; rulingId?: string; type: string; detail?: string }>();
  if (!ANALYST_EVENTS.includes(b.type)) return c.json(fail(`Analysts cannot log "${b.type}" events`), 422);
  const problem = await unknownRefs(c.env.DB, b.assetId, b.rulingId, true);
  if (problem) return c.json(fail(problem), 422);
  await c.env.DB.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(b.assetId, b.rulingId ?? null, b.type, new Date().toISOString(), b.detail ?? null)
    .run();
  return c.json({ ok: true }, 201);
});

analyst.get("/requests", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM requests WHERE status = 'open' ORDER BY at").all();
  return c.json(results);
});

analyst.post("/requests/:id/done", async (c) => {
  const b = await c.req.json<{ result?: string }>().catch(() => ({} as { result?: string }));
  const r = await c.env.DB.prepare("UPDATE requests SET status = 'done', result = ? WHERE id = ? AND status = 'open'")
    .bind(b.result?.trim() || null, c.req.param("id")).run();
  if (!r.meta.changes) return c.json(fail("No open request with that id"), 422);
  return c.json({ ok: true });
});

analyst.post("/snapshot", async (c) => {
  const b = await c.req.json<{ listings?: Listing[]; limit?: number }>().catch(() => ({} as { listings?: Listing[]; limit?: number }));
  let listings = b.listings;
  if (!listings) {
    if (!c.env.CMC_API_KEY) return c.json(fail("No listings given and no CoinMarketCap key configured"), 422);
    listings = await fetchListings(c.env.CMC_API_KEY, b.limit ?? 500);
  }
  const at = new Date().toISOString();
  const db = c.env.DB;
  for (let i = 0; i < listings.length; i += 50) {
    await db.batch(listings.slice(i, i + 50).map((l) =>
      db.prepare("INSERT INTO market_snapshots (taken_at, cmc_id, symbol, name, rank) VALUES (?, ?, ?, ?, ?)").bind(at, String(l.id), l.symbol, l.name, l.cmc_rank)));
  }
  return c.json({ takenAt: at, count: listings.length }, 201);
});
