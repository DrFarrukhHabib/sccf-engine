import { Hono } from "hono";
import { loadCatalog } from "../catalog/load";
import type { Answer, Code, Status } from "../db/types";
import { fetchListings, type Listing } from "../market/cmc";
import { buildPublic } from "../public/build";
import { assertPublicSafe } from "../public/guard";
import { Refused, standingConfirm } from "../review/approve";
import { badSuppliedCode, CODES_BY_STATUS, codeFitsStatus, deriveOutcome } from "../rules/derive";
import type { Bindings } from "../index";
import { backfillList } from "../backfill";
import { weeklyReport } from "../report";
import { fastLane, MATCHES, RANKS } from "../waves";
import { linkQueue, proposeLink } from "../wraplinks";
import { namesToken, wrongToken } from "../identity";
import { Conflict, copyQueue, linkOwnAsset, recordSurvey, submitCopyCheck, validateCopy, type CopySubmission } from "../copies";

const BATCH = 15;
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
  if (c.res.status < 400) {
    try { await seen(c.env.DB, c.req.method === "GET"); } catch { /* the check-in never blocks the answer */ }
  }
});

/** A refused draft is logged on its token, so the weekly report shows what the analyst got wrong. */
analyst.use("/drafts", async (c, next) => {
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
 * Tokens the Scholar returned or reopened, or the Checker returned, that still have no newer draft. They stay on this list until a new
 * draft arrives, even if the answer was marked applied without one.
 */
export const REDRAFTS_SQL = `SELECT q.id AS questionId, q.asset_id AS assetId, a.name, a.ticker, q.answer AS note, q.answered_at AS answeredAt,
    (SELECT r.id FROM rulings r WHERE r.asset_id = q.asset_id ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1) AS supersedes
  FROM questions q JOIN assets a ON a.id = q.asset_id
  WHERE q.answer IS NOT NULL AND (q.question LIKE 'Returned by the Scholar%' OR q.question LIKE 'Reopened by the Scholar%' OR q.question LIKE 'Returned by the Checker%')
    AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.asset_id = q.asset_id AND n.created_at > q.answered_at)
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
         AND NOT EXISTS (SELECT 1 FROM rulings d WHERE d.asset_id = a.id
           AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = d.id AND s.role IN ('approved', 'standing'))
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = d.id AND e.type = 'Return')
           AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = d.id))
       ORDER BY a.next_review, a.id LIMIT ?`,
    )
    .bind(BATCH).all();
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

interface DraftBody {
  assetId: string;
  section: string;
  answers: Record<string, Answer>;
  codes?: Record<string, Code>;
  evidence?: Record<string, { evidence?: string; sourceUrl?: string; accessedAt?: string }>;
  rewards?: { section: string; answers: Record<string, Answer> }[];
  confidence: "High" | "Medium" | "Low";
  supersedes?: string;
  publicFields: { what: string; why?: string; how?: string; know?: string };
  /** The token's chains and contract addresses, as confirmed in the identity step. */
  networks?: { network: string; address: string }[];
  cardUrl?: string;
  /** Wrapped tokens (WRAP-4, WRAP-5): the asset whose approved ruling they take. */
  underlyingAssetId?: string;
  /** WRAP-4: the added feature's own table (yield through LST, rewards through REWARD). */
  feature?: { section: string; answers: Record<string, Answer>; codes?: Record<string, Code> };
  /** Tokenized shares ruled "Check the company": the company behind the token, so users can screen it themselves. */
  company?: { name?: string; stockTicker?: string; exchange?: string };
  /** Gold and silver tokens: the metal behind the token. The same metal is exchanged only in equal weight. */
  metal?: string;
  /** A plain-language report for the Scholar, in full sentences. Internal only. */
  briefing?: { project?: string; token?: string; findings?: string[]; uncertain?: string[]; reasoning?: string } | null;
}

/** Checks the Scholar's briefing; returns what is missing, or null when it is complete. */
function briefingProblem(b: DraftBody["briefing"]): string | null {
  const need = "briefing is required: {project, token, findings, uncertain, reasoning} in full, plain sentences";
  if (!b || typeof b !== "object") return need;
  for (const k of ["project", "token", "reasoning"] as const)
    if (typeof b[k] !== "string" || b[k]!.trim().length < 30) return `briefing.${k} needs at least one full sentence`;
  if (!Array.isArray(b.findings) || b.findings.filter((f) => typeof f === "string" && f.trim()).length < 2)
    return "briefing.findings needs at least two findings, each a full sentence";
  if (b.uncertain !== undefined && !Array.isArray(b.uncertain)) return "briefing.uncertain must be a list (it may be empty)";
  return null;
}

const SEVERITY: Record<string, number> = { Halal: 0, "Check the company": 1, Doubtful: 2, Haram: 3 };
/** The stricter of two results: the more severe status, then the higher code within it. */
const stricter = (a: { status: Status; code: Code }, b: { status: Status; code: Code }) =>
  SEVERITY[b.status] > SEVERITY[a.status] || (b.status === a.status && b.code > a.code) ? b : a;

async function approvedRuling(db: D1Database, assetId: string) {
  return db.prepare(
    `SELECT r.status, r.code FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
     WHERE r.asset_id = ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
     ORDER BY s.at DESC LIMIT 1`,
  ).bind(assetId).first<{ status: Status; code: Code }>();
}

const WEB = /^https?:\/\/[^\s]+$/i;
const SCHOLAR = /^scholar-answer:(.+)$/;

/** The research quality floor. Returns what is missing, or null when the draft passes. */
async function qualityFloor(db: D1Database, assetId: string, answers: Record<string, Answer>,
  evidence: NonNullable<DraftBody["evidence"]>): Promise<string | null> {
  const web = new Set<string>();
  for (const [id, a] of Object.entries(answers)) {
    const ev = evidence[id];
    const url = ev?.sourceUrl?.trim();
    if (!url) {
      if (a === "yes") return `Cite a source for ${id}: every "yes" answer needs one`;
      continue;
    }
    const scholar = url.match(SCHOLAR);
    if (scholar) {
      const q = await db.prepare("SELECT 1 FROM questions WHERE id = ? AND asset_id = ? AND answer IS NOT NULL AND question NOT LIKE 'Returned by the Checker%'").bind(scholar[1], assetId).first();
      if (!q) return `${id} cites ${url}, which is not an answered question for ${assetId}`;
      continue;
    }
    if (!WEB.test(url)) return `${id}: the source must be a web address (https://…) or scholar-answer:<question id>`;
    if (!ev?.accessedAt?.trim()) return `${id}: give the access date for ${url}`;
    if (!ev?.evidence?.trim()) return `${id}: say what ${url} shows`;
    web.add(url.replace(/[#?].*$/, "").replace(/\/$/, "").toLowerCase());
  }
  if (web.size < 2) return `A draft must rest on at least two different web sources (found ${web.size})`;
  return null;
}

analyst.post("/drafts", async (c) => {
  const db = c.env.DB;
  const b = await c.req.json<DraftBody>();
  const asset = await db.prepare("SELECT id, name, ticker, class FROM assets WHERE id = ?").bind(b.assetId).first<{ id: string; name: string; ticker: string; class: string }>();
  if (!asset) return c.json(fail(`Unknown asset ${b.assetId}`), 422);
  // Clear refusals instead of database errors for malformed input.
  if (typeof b.section !== "string" || !b.section.trim()) return c.json(fail("section is required: the catalog table that rules the token"), 422);
  if (!["High", "Medium", "Low"].includes(b.confidence)) return c.json(fail("confidence must be High, Medium or Low"), 422);
  for (const set of [b.answers, ...(Array.isArray(b.rewards) ? b.rewards.map((r) => r?.answers) : []), b.feature?.answers]) {
    if (set === undefined) continue;
    if (!set || typeof set !== "object" || Array.isArray(set)) return c.json(fail("answers must be an object: {checkId: yes | no | not_found}"), 422);
    for (const [id, a] of Object.entries(set))
      if (!["yes", "no", "not_found"].includes(a as string)) return c.json(fail(`${id}: answer yes, no or not_found (got "${String(a)}")`), 422);
  }
  if (b.underlyingAssetId && b.underlyingAssetId === b.assetId) return c.json(fail("underlyingAssetId must name another token"), 422);
  if (b.networks !== undefined && !Array.isArray(b.networks)) return c.json(fail("networks must be a list: [{network, address}]"), 422);

  // No duplicate rulings in one run: a token drafted and auto-confirmed under standing approval in the last 2 hours
  // is not drafted again, unless the new draft names that ruling as the one it replaces, or the Scholar returned it,
  // reopened it or answered a question on it since. (A second draft naming nothing, or an older ruling, is the
  // duplicate: e.g. the same token reached from the batch and again from the backfill list in one run.)
  const recent = await db.prepare(
    `SELECT r.id FROM rulings r WHERE r.asset_id = ? AND r.created_at > ?
       AND EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = r.id AND s.role = 'standing')
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.asset_id = r.asset_id AND e.type = 'Return' AND e.at > r.created_at)
       AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.asset_id = r.asset_id AND q.answered_at > r.created_at)
     ORDER BY r.created_at DESC LIMIT 1`,
  ).bind(b.assetId, new Date(Date.now() - 2 * 3600_000).toISOString()).first<{ id: string }>();
  if (recent && b.supersedes !== recent.id)
    return c.json(fail(`${b.assetId} was already drafted and confirmed in this run (ruling ${recent.id}); do not draft it again in this run. Move on to the next token.`), 409);
  if (b.rewards !== undefined && !Array.isArray(b.rewards)) return c.json(fail("rewards must be a list: [{section, answers}]"), 422);

  if (b.supersedes) {
    const prev = await db.prepare("SELECT asset_id FROM rulings WHERE id = ?").bind(b.supersedes).first<{ asset_id: string }>();
    if (!prev || prev.asset_id !== b.assetId) return c.json(fail(`supersedes must name an earlier ruling of ${b.assetId}`), 422);
  }
  // A redraft that names nothing replaces the token's open draft (unapproved, not returned, not already replaced).
  if (!b.supersedes) {
    const open = await db.prepare(
      `SELECT r.id FROM rulings r WHERE r.asset_id = ?
         AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = r.id AND s.role IN ('approved','standing'))
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
         AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = r.id)
       ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1`,
    ).bind(b.assetId).first<{ id: string }>();
    if (open) b.supersedes = open.id;
  }
  // With no open draft, a re-review replaces the token's published ruling: link it, so the two can be compared.
  if (!b.supersedes) {
    const published = await db.prepare(
      `SELECT r.id FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
       WHERE r.asset_id = ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
       ORDER BY s.at DESC LIMIT 1`,
    ).bind(b.assetId).first<{ id: string }>();
    if (published) b.supersedes = published.id;
  }
  const codeIssue = badSuppliedCode(b.codes) ?? badSuppliedCode(b.feature?.codes);
  if (codeIssue) return c.json(fail(codeIssue), 422);
  const catalog = await loadCatalog(db, "1.0");
  // Every draft passes the ZERO gate first ("Is it an asset?"): it can stop the review or send it to WRAP.
  const zeroIds = (catalog.sections.ZERO ?? []).filter((c) => !c.question.startsWith("Otherwise")).map((c) => c.id);
  const missing = zeroIds.filter((id) => !(id in (b.answers ?? {})));
  if (missing.length) return c.json(fail(`Answer the ZERO checks first: ${missing.join(", ")}`), 422);
  let outcome;
  try {
    const zero = deriveOutcome(catalog, "ZERO", Object.fromEntries(zeroIds.map((id) => [id, b.answers[id]])));
    if (zero.route === "WRAP" && b.section !== "WRAP") return c.json(fail("ZERO-2 says this is a bridged or wrapped copy: submit it through WRAP"), 422);
    if (b.section === "WRAP" && zero.route !== "WRAP")
      return c.json(fail("Only a bridged or wrapped copy is ruled through WRAP: ZERO-2 must be yes, otherwise use the token's own table"), 422);
    if (b.section === "ZERO") return c.json(fail("ZERO is the first step, not a table: submit the token's own table"), 422);
    outcome = zero.status ? zero : deriveOutcome(catalog, b.section, b.answers, b.codes);
    for (const r of b.rewards ?? []) outcome.rewardRulings.push(...deriveOutcome(catalog, r.section, r.answers).rewardRulings);
  } catch (e) {
    return c.json(fail((e as Error).message), 422);
  }
  /** The original a WRAP draft took its ruling from: stored with the draft, so the copy can follow it later. */
  let underlying: { assetId: string; hasFeature: boolean } | null = null;
  if (outcome.route === "UNDERLYING" || outcome.route === "UNDERLYING_AND_FEATURE") {
    underlying = { assetId: b.underlyingAssetId!, hasFeature: outcome.route === "UNDERLYING_AND_FEATURE" };
    const under = b.underlyingAssetId ? await approvedRuling(db, b.underlyingAssetId) : null;
    if (!under) return c.json(fail(b.underlyingAssetId
      ? `underlyingAssetId ${b.underlyingAssetId} has no approved ruling yet: review the original token first, or raise a question`
      : "A wrapped token needs underlyingAssetId: the SCCF id of the original token it copies (for WBTC, Bitcoin's SCCF id), which must have an approved ruling. Find it with GET /analyst/assets?q=<name or ticker>"), 422);
    let result = under;
    if (outcome.route === "UNDERLYING_AND_FEATURE") {
      if (!b.feature) return c.json(fail("WRAP-4: submit the added feature's table in `feature`"), 422);
      let f;
      try { f = deriveOutcome(catalog, b.feature.section, b.feature.answers, b.feature.codes); }
      catch (e) { return c.json(fail((e as Error).message), 422); }
      outcome.rewardRulings.push(...f.rewardRulings);
      if (f.status && f.code) result = stricter(under, { status: f.status, code: f.code });
      else if (f.route || f.sendToScholar) outcome.sendToScholar = true;
    }
    outcome.status = result.status;
    outcome.code = result.code;
    delete outcome.route;
  }
  if (outcome.route) return c.json(fail(`This table routes to ${outcome.route}: submit the answers for that table`), 422);
  if (!outcome.status || !outcome.code) return c.json(fail("No status or code could be derived: raise a question for the Scholar"), 422);
  // A table other than the token's registered class is allowed (a table can route elsewhere), but the Scholar decides it.
  if (b.section !== asset.class) outcome.sendToScholar = true;
  // A supplied code must belong to the derived status: "Halal, R2" or "Halal, R7" is a contradiction.
  if (!codeFitsStatus(outcome.status, outcome.code))
    return c.json(fail(`${outcome.decidingCheckId} gives ${outcome.status}, but the code ${outcome.code} belongs to another status: give one of ${CODES_BY_STATUS[outcome.status].join(", ")}`), 422);

  // The standard record: every ruling explains what the token is, why it got this ruling, and how to use it.
  for (const [k, label] of [["what", "what it is"], ["why", "why"], ["how", "how to use it"]] as const)
    if (!b.publicFields?.[k]?.trim()) return c.json(fail(`publicFields.${k} (${label}) is required`), 422);
  // The ruling report link is shown on the Scholar's Desk: only a plain web address, never a script link.
  if (b.cardUrl !== undefined && b.cardUrl !== null && (typeof b.cardUrl !== "string" || !/^https:\/\/[^\s"'<>]+$/i.test(b.cardUrl.trim())))
    return c.json(fail("cardUrl must be a web address starting with https://"), 422);
  if (!Array.isArray(b.networks) || b.networks.length === 0)
    return c.json(fail("networks is required: list the token's chains and contract addresses; a native coin gives its chain with address 'native'"), 422);
  for (const n of b.networks ?? [])
    if (!n?.network?.trim() || !n?.address?.trim()) return c.json(fail("Each network needs a network name and an address"), 422);

  // Quality floor: every "yes" cites a source, web sources carry an access date, and a draft rests on at least two web sources.
  const answered: Record<string, Answer> = { ...b.answers };
  for (const r of b.rewards ?? []) Object.assign(answered, r.answers);
  if (b.feature) Object.assign(answered, b.feature.answers);
  const briefingIssue = briefingProblem(b.briefing);
  if (briefingIssue) return c.json(fail(briefingIssue), 422);
  // The review must be about the token it is filed under.
  if (!namesToken(asset, [b.briefing!.project, b.briefing!.token, b.briefing!.reasoning, ...(b.briefing!.findings ?? []), b.publicFields.what, b.evidence?.["ZERO-1"]?.evidence]))
    return c.json(fail(wrongToken(b.assetId, asset, "draft")), 422);
  const floor = await qualityFloor(db, b.assetId, answered, b.evidence ?? {});
  if (floor) return c.json(fail(floor), 422);

  // "Check the company": the company is named with the ruling, so a user can look it up on a Shariah stock-screening service.
  let company: { name: string; stockTicker: string; exchange: string } | null = null;
  if (outcome.status === "Check the company") {
    const f = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    const [name, stockTicker, exchange] = [f(b.company?.name), f(b.company?.stockTicker), f(b.company?.exchange)];
    if (!name || !stockTicker || !exchange || [name, stockTicker, exchange].some((x) => x.length > 100))
      return c.json(fail("company is required for a \"Check the company\" result: {name, stockTicker, exchange} of the company behind the token (each at most 100 characters)"), 422);
    company = { name, stockTicker, exchange };
  }

  // Gold and silver tokens: the metal is stored with the ruling, so a swapping app never swaps gold directly for gold.
  let metal: string | null = null;
  if (b.section === "GOLD" || asset.class === "GOLD") {
    if (b.metal !== "gold" && b.metal !== "silver") return c.json(fail("metal is required for a gold or silver token: \"gold\" or \"silver\""), 422);
    metal = b.metal;
  } else if (b.metal !== undefined && b.metal !== null) {
    return c.json(fail("metal is only for tokens ruled through the GOLD table"), 422);
  }

  const now = new Date().toISOString();
  let card;
  try {
    for (const v of Object.values(b.publicFields)) if (v) assertPublicSafe(v);
    card = buildPublic(catalog, outcome, { section: b.section, whatItIs: b.publicFields.what, approvedAt: null, lastReviewed: now });
  } catch (e) {
    return c.json(fail((e as Error).message), 422);
  }

  const id = crypto.randomUUID();
  // The exact wording each answer was given to, kept with the ruling (rule wording can change later).
  const wording = new Map<string, string>();
  for (const checks of Object.values(catalog.sections)) for (const ch of checks) wording.set(ch.id, ch.question);
  const allAnswers: Record<string, Answer> = { ...b.answers };
  for (const r of b.rewards ?? []) Object.assign(allAnswers, r.answers);
  if (b.feature) Object.assign(allAnswers, b.feature.answers);
  // A re-review revisits an approved ruling; until something is approved, every draft is a first review.
  const reviewType = (await approvedRuling(db, b.assetId)) ? "Re-review" : "First";

  await db.batch([
    db.prepare(
      `INSERT INTO rulings (id, asset_id, criteria_version, status, code, class, confidence, review_type, deciding_check, deciding_question,
         checks_structured, send_to_scholar, card_url, prepared_at, supersedes, created_at, briefing)
       VALUES (?, ?, '1.0', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, b.assetId, outcome.status, outcome.code, b.section, b.confidence, reviewType, outcome.decidingCheckId,
      (outcome.decidingCheckId && wording.get(outcome.decidingCheckId)) ?? null,
      outcome.sendToScholar ? 1 : 0, b.cardUrl?.trim() || null, now, b.supersedes ?? null, now,
      JSON.stringify({ project: b.briefing!.project!.trim(), token: b.briefing!.token!.trim(),
        findings: b.briefing!.findings!.filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim()),
        uncertain: (b.briefing!.uncertain ?? []).filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim()),
        reasoning: b.briefing!.reasoning!.trim() })),
    ...Object.entries(allAnswers).map(([checkId, answer]) => {
      const ev = b.evidence?.[checkId];
      return db.prepare("INSERT INTO ruling_checks (ruling_id, check_id, answer, evidence, source_url, accessed_at, question) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(id, checkId, answer, ev?.evidence ?? null, ev?.sourceUrl ?? null, ev?.accessedAt ?? null, wording.get(checkId) ?? null);
    }),
    db.prepare("INSERT INTO public_fields (ruling_id, what, why, how, know, usage_line, card_json) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, b.publicFields.what, b.publicFields.why ?? null, b.publicFields.how ?? null, b.publicFields.know ?? null, card.usageLine, JSON.stringify(card)),
    db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, ?, ?, ?)")
      .bind(b.assetId, id, reviewType, now, `Draft prepared: ${outcome.status}, ${outcome.code} via ${outcome.decidingCheckId}`),
    ...(b.networks ?? []).map((n) =>
      db.prepare("INSERT OR IGNORE INTO network_addresses (asset_id, ruling_id, network, address, source, checked_at) VALUES (?, ?, ?, ?, 'analyst', ?)")
        .bind(b.assetId, id, n.network.trim(), n.address.trim(), now)),
    ...(company ? [db.prepare("INSERT INTO ruling_company (ruling_id, name, stock_ticker, exchange) VALUES (?, ?, ?, ?)")
      .bind(id, company.name, company.stockTicker, company.exchange)] : []),
    ...(metal ? [db.prepare("INSERT INTO ruling_metal (ruling_id, metal) VALUES (?, ?)").bind(id, metal)] : []),
    ...(underlying ? [db.prepare("INSERT INTO ruling_underlying (ruling_id, underlying_asset_id, has_feature) VALUES (?, ?, ?)")
      .bind(id, underlying.assetId, underlying.hasFeature ? 1 : 0)] : []),
  ]);

  // A copy the Scholar sent for its own ruling now has its own SCCF id: the original's list of copies names it.
  // This holds whatever the result: a copy whose backing is lost is ruled without taking its original's status.
  if (b.section === "WRAP" && b.underlyingAssetId) await linkOwnAsset(db, b.assetId, b.underlyingAssetId, b.networks ?? []);

  // An unchanged re-review is confirmed under the Scholar's standing approval (his decision of 10 December 2026);
  // anything else stays on the desk, and the reason is returned.
  let standing: { confirmed: boolean; reason?: string } | undefined;
  if (reviewType === "Re-review") {
    try { await standingConfirm(db, id); standing = { confirmed: true }; }
    catch (e) { if (e instanceof Refused) standing = { confirmed: false, reason: e.message }; else throw e; }
  }
  return c.json({ rulingId: id, ...outcome, ...(standing ? { standing } : {}) }, 201);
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
    facts?: { text?: string; source?: string }[]; notFound?: string[]; options?: string[];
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
  const options = Array.isArray(b.options) ? b.options.map((o) => String(o).trim()).filter(Boolean) : [];
  if (b.options && (options.length < 2 || options.length > 5)) return c.json(fail("Give 2 to 5 options, or none"), 422);
  const problem = await unknownRefs(c.env.DB, b.assetId, b.rulingId, false);
  if (problem) return c.json(fail(problem), 422);
  // A question filed under the wrong token would have the Scholar's answer applied to that token.
  if (b.assetId) {
    const a = (await c.env.DB.prepare("SELECT name, ticker FROM assets WHERE id = ?").bind(b.assetId).first<{ name: string; ticker: string }>())!;
    if (!namesToken(a, [question, about, ...facts.map((f) => f.text), ...options])) return c.json(fail(wrongToken(b.assetId, a, "question")), 422);
    const codes = (question.match(/\b(H[12]|D[1-5]|R[1-57]|S1|[A-Z]{2,6}-\d+)\b/g) ?? []).filter((x) => !`${a.name} ${a.ticker}`.includes(x));
    if (codes.length) return c.json(fail(`Ask in plain words, without rulebook codes (${codes.join(", ")}). Codes belong in the options; the desk explains them there`), 422);
    // One question per token at a time: two could be answered differently.
    const asked = await c.env.DB.prepare("SELECT id, question FROM questions WHERE asset_id = ? AND answer IS NULL LIMIT 1").bind(b.assetId).first<{ id: string; question: string }>();
    if (asked) return c.json(fail(`A question on ${b.assetId} is already waiting for the Scholar (${asked.id}: "${asked.question}"). Do not ask again; go on to another token.`), 409);
  }
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO questions (id, asset_id, ruling_id, question, context, options_json) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, b.assetId ?? null, b.rulingId ?? null, question, JSON.stringify({ about, facts, notFound, rule, places }), options.length ? JSON.stringify(options) : null)
    .run();
  return c.json({ id }, 201);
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
     FROM questions q LEFT JOIN assets a ON a.id = q.asset_id WHERE q.answer IS NOT NULL AND q.applied = 0 ORDER BY q.answered_at`,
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
