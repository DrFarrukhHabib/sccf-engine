/**
 * Builds a ruling from the AI Analyst's research: checks it, derives its result from the catalog, and gives the
 * statements that store it. Used for a draft, and for each finished answer to a question, so both meet the same standard.
 */
import type { Catalog } from "../catalog/load";
import { loadCatalog } from "../catalog/load";
import type { Answer, Code, Status } from "../db/types";
import { Conflict, linkOwnAsset } from "../copies";
import { namesToken, wrongToken } from "../identity";
import { buildPublic, type PublicCard } from "../public/build";
import { assertPublicSafe } from "../public/guard";
import { badSuppliedCode, CODES_BY_STATUS, codeFitsStatus, deriveOutcome, type Outcome } from "../rules/derive";
import { Refused } from "./approve";

export interface DraftBody {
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
  briefing?: { project?: string; token?: string; findings?: string[]; uncertain?: string[]; reasoning?: string;
    /** The strongest point for a different ruling, and whether it is serious (a judgment call) or not (a clear case). */
    otherSide?: { point?: string; serious?: boolean } } | null;
}

/** Checks the Scholar's briefing; returns what is missing, or null when it is complete. */
function briefingProblem(b: DraftBody["briefing"], asking?: string): string | null {
  const need = "briefing is required: {project, token, findings, uncertain, reasoning, otherSide} in full, plain sentences";
  if (!b || typeof b !== "object") return need;
  for (const k of ["project", "token", "reasoning"] as const)
    if (typeof b[k] !== "string" || b[k]!.trim().length < 30) return `briefing.${k} needs at least one full sentence`;
  if (!Array.isArray(b.findings) || b.findings.filter((f) => typeof f === "string" && f.trim()).length < 2)
    return "briefing.findings needs at least two findings, each a full sentence";
  if (b.uncertain !== undefined && !Array.isArray(b.uncertain)) return "briefing.uncertain must be a list (it may be empty)";
  // A finished answer to a question needs none: the question itself puts both sides.
  if (!asking && (typeof b.otherSide?.point !== "string" || b.otherSide.point.trim().length < 30 || typeof b.otherSide.serious !== "boolean"))
    return "briefing.otherSide is required: {point, serious}, the strongest point for a different ruling in one or two full sentences, and true if a careful scholar could decide the case by it, false if not";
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
  evidence: NonNullable<DraftBody["evidence"]>, asking?: string): Promise<string | null> {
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
      if (asking && scholar[1] === asking) continue; // the answer being chosen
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

/** What every version of one draft shares, read once. */
export interface DraftContext {
  asset: { id: string; name: string; ticker: string; class: string }; catalog: Catalog; reviewType: "First" | "Re-review"; supersedes: string | null;
}

/** Reads the token and the ruling a draft replaces. Throws Refused (422) or Conflict (409). */
export async function draftContext(db: D1Database, b: { assetId: string; supersedes?: string | null }): Promise<DraftContext> {
  const asset = await db.prepare("SELECT id, name, ticker, class FROM assets WHERE id = ?").bind(b.assetId).first<{ id: string; name: string; ticker: string; class: string }>();
  if (!asset) throw new Refused(`Unknown asset ${b.assetId}`);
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
    throw new Conflict(`${b.assetId} was already drafted and confirmed in this run (ruling ${recent.id}); do not draft it again in this run. Move on to the next token.`);
  let supersedes = b.supersedes || null;
  if (supersedes) {
    const prev = await db.prepare("SELECT asset_id FROM rulings WHERE id = ?").bind(supersedes).first<{ asset_id: string }>();
    if (!prev || prev.asset_id !== b.assetId) throw new Refused(`supersedes must name an earlier ruling of ${b.assetId}`);
  }
  // A new draft always replaces the token's open draft (unapproved, not returned, not already replaced), even when it
  // names an older ruling: two open drafts of one token must never wait side by side (MindWaveDAO, 21 Dec 2026).
  {
    const open = await db.prepare(
      `SELECT r.id FROM rulings r WHERE r.asset_id = ?
         AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = r.id AND s.role IN ('approved','standing'))
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
         AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = r.id)
       ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1`,
    ).bind(b.assetId).first<{ id: string }>();
    if (open && open.id !== supersedes) supersedes = open.id;
  }
  // With no open draft, a re-review replaces the token's published ruling: link it, so the two can be compared.
  if (!supersedes) {
    const published = await db.prepare(
      `SELECT r.id FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
       WHERE r.asset_id = ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
       ORDER BY s.at DESC LIMIT 1`,
    ).bind(b.assetId).first<{ id: string }>();
    if (published) supersedes = published.id;
  }
  // A re-review revisits an approved ruling; until something is approved, every draft is a first review.
  const reviewType = (await approvedRuling(db, b.assetId)) ? "Re-review" : "First";
  return { asset, catalog: await loadCatalog(db, "1.0"), reviewType, supersedes };
}

export interface Evaluated {
  outcome: Outcome & { status: Status; code: Code }; card: PublicCard; company: { name: string; stockTicker: string; exchange: string } | null;
  metal: string | null; underlying: { assetId: string; hasFeature: boolean } | null;
}

/** Checks one draft in full and derives its result. `asking`: the question whose answer it would be, not yet answered. Throws Refused. */
export async function evaluateDraft(db: D1Database, { asset, catalog }: DraftContext, b: DraftBody, now: string, asking?: string): Promise<Evaluated> {
  // Clear refusals instead of database errors for malformed input.
  if (typeof b.section !== "string" || !b.section.trim()) throw new Refused("section is required: the catalog table that rules the token");
  if (!["High", "Medium", "Low"].includes(b.confidence)) throw new Refused("confidence must be High, Medium or Low");
  for (const set of [b.answers, ...(Array.isArray(b.rewards) ? b.rewards.map((r) => r?.answers) : []), b.feature?.answers]) {
    if (set === undefined) continue;
    if (!set || typeof set !== "object" || Array.isArray(set)) throw new Refused("answers must be an object: {checkId: yes | no | not_found}");
    for (const [id, a] of Object.entries(set))
      if (!["yes", "no", "not_found"].includes(a as string)) throw new Refused(`${id}: answer yes, no or not_found (got "${String(a)}")`);
  }
  if (b.underlyingAssetId && b.underlyingAssetId === b.assetId) throw new Refused("underlyingAssetId must name another token");
  if (b.networks !== undefined && !Array.isArray(b.networks)) throw new Refused("networks must be a list: [{network, address}]");

  if (b.rewards !== undefined && !Array.isArray(b.rewards)) throw new Refused("rewards must be a list: [{section, answers}]");

  const codeIssue = badSuppliedCode(b.codes) ?? badSuppliedCode(b.feature?.codes);
  if (codeIssue) throw new Refused(codeIssue);
  // Every draft passes the ZERO gate first ("Is it an asset?"): it can stop the review or send it to WRAP.
  const zeroIds = (catalog.sections.ZERO ?? []).filter((c) => !c.question.startsWith("Otherwise")).map((c) => c.id);
  const missing = zeroIds.filter((id) => !(id in (b.answers ?? {})));
  if (missing.length) throw new Refused(`Answer the ZERO checks first: ${missing.join(", ")}`);
  let outcome;
  try {
    const zero = deriveOutcome(catalog, "ZERO", Object.fromEntries(zeroIds.map((id) => [id, b.answers[id]])));
    if (zero.route === "WRAP" && b.section !== "WRAP") throw new Refused("ZERO-2 says this is a bridged or wrapped copy: submit it through WRAP");
    if (b.section === "WRAP" && zero.route !== "WRAP")
      throw new Refused("Only a bridged or wrapped copy is ruled through WRAP: ZERO-2 must be yes, otherwise use the token's own table");
    if (b.section === "ZERO") throw new Refused("ZERO is the first step, not a table: submit the token's own table");
    outcome = zero.status ? zero : deriveOutcome(catalog, b.section, b.answers, b.codes);
    for (const r of b.rewards ?? []) outcome.rewardRulings.push(...deriveOutcome(catalog, r.section, r.answers).rewardRulings);
  } catch (e) {
    throw new Refused((e as Error).message);
  }
  /** The original a WRAP draft took its ruling from: stored with the draft, so the copy can follow it later. */
  let underlying: { assetId: string; hasFeature: boolean } | null = null;
  if (outcome.route === "UNDERLYING" || outcome.route === "UNDERLYING_AND_FEATURE") {
    underlying = { assetId: b.underlyingAssetId!, hasFeature: outcome.route === "UNDERLYING_AND_FEATURE" };
    const under = b.underlyingAssetId ? await approvedRuling(db, b.underlyingAssetId) : null;
    if (!under) throw new Refused(b.underlyingAssetId
      ? `underlyingAssetId ${b.underlyingAssetId} has no approved ruling yet: review the original token first, or raise a question`
      : "A wrapped token needs underlyingAssetId: the SCCF id of the original token it copies (for WBTC, Bitcoin's SCCF id), which must have an approved ruling. Find it with GET /analyst/assets?q=<name or ticker>");
    let result = under;
    if (outcome.route === "UNDERLYING_AND_FEATURE") {
      if (!b.feature) throw new Refused("WRAP-4: submit the added feature's table in `feature`");
      let f;
      try { f = deriveOutcome(catalog, b.feature.section, b.feature.answers, b.feature.codes); }
      catch (e) { throw new Refused((e as Error).message); }
      outcome.rewardRulings.push(...f.rewardRulings);
      if (f.status && f.code) result = stricter(under, { status: f.status, code: f.code });
      else if (f.route || f.sendToScholar) outcome.sendToScholar = true;
    }
    outcome.status = result.status;
    outcome.code = result.code;
    delete outcome.route;
  }
  if (outcome.route) throw new Refused(`This table routes to ${outcome.route}: submit the answers for that table`);
  if (!outcome.status || !outcome.code) throw new Refused("No status or code could be derived: raise a question for the Scholar");
  // A table other than the token's registered class is allowed (a table can route elsewhere), but the Scholar decides it.
  if (b.section !== asset.class) outcome.sendToScholar = true;
  // A supplied code must belong to the derived status: "Halal, R2" or "Halal, R7" is a contradiction.
  if (!codeFitsStatus(outcome.status, outcome.code))
    throw new Refused(`${outcome.decidingCheckId} gives ${outcome.status}, but the code ${outcome.code} belongs to another status: give one of ${CODES_BY_STATUS[outcome.status].join(", ")}`);

  // The standard record: every ruling explains what the token is, why it got this ruling, and how to use it.
  for (const [k, label] of [["what", "what it is"], ["why", "why"], ["how", "how to use it"]] as const)
    if (!b.publicFields?.[k]?.trim()) throw new Refused(`publicFields.${k} (${label}) is required`);
  // The ruling report link is shown on the Scholar's Desk: only a plain web address, never a script link.
  if (b.cardUrl !== undefined && b.cardUrl !== null && (typeof b.cardUrl !== "string" || !/^https:\/\/[^\s"'<>]+$/i.test(b.cardUrl.trim())))
    throw new Refused("cardUrl must be a web address starting with https://");
  if (!Array.isArray(b.networks) || b.networks.length === 0)
    throw new Refused("networks is required: list the token's chains and contract addresses; a native coin gives its chain with address 'native'");
  for (const n of b.networks ?? [])
    if (!n?.network?.trim() || !n?.address?.trim()) throw new Refused("Each network needs a network name and an address");

  // Quality floor: every "yes" cites a source, web sources carry an access date, and a draft rests on at least two web sources.
  const answered: Record<string, Answer> = { ...b.answers };
  for (const r of b.rewards ?? []) Object.assign(answered, r.answers);
  if (b.feature) Object.assign(answered, b.feature.answers);
  const briefingIssue = briefingProblem(b.briefing, asking);
  if (briefingIssue) throw new Refused(briefingIssue);
  // The review must be about the token it is filed under.
  if (!namesToken(asset, [b.briefing!.project, b.briefing!.token, b.briefing!.reasoning, ...(b.briefing!.findings ?? []), b.publicFields.what, b.evidence?.["ZERO-1"]?.evidence]))
    throw new Refused(wrongToken(b.assetId, asset, "draft"));
  const floor = await qualityFloor(db, b.assetId, answered, b.evidence ?? {}, asking);
  if (floor) throw new Refused(floor);

  // "Check the company": the company is named with the ruling, so a user can look it up on a Shariah stock-screening service.
  let company: { name: string; stockTicker: string; exchange: string } | null = null;
  if (outcome.status === "Check the company") {
    const f = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    const [name, stockTicker, exchange] = [f(b.company?.name), f(b.company?.stockTicker), f(b.company?.exchange)];
    if (!name || !stockTicker || !exchange || [name, stockTicker, exchange].some((x) => x.length > 100))
      throw new Refused("company is required for a \"Check the company\" result: {name, stockTicker, exchange} of the company behind the token (each at most 100 characters)");
    company = { name, stockTicker, exchange };
  }

  // Gold and silver tokens: the metal is stored with the ruling, so a swapping app never swaps gold directly for gold.
  let metal: string | null = null;
  if (b.section === "GOLD" || asset.class === "GOLD") {
    if (b.metal !== "gold" && b.metal !== "silver") throw new Refused("metal is required for a gold or silver token: \"gold\" or \"silver\"");
    metal = b.metal;
  } else if (b.metal !== undefined && b.metal !== null) {
    throw new Refused("metal is only for tokens ruled through the GOLD table");
  }

  let card;
  try {
    for (const v of Object.values(b.publicFields)) if (v) assertPublicSafe(v);
    card = buildPublic(catalog, outcome, { section: b.section, whatItIs: b.publicFields.what, approvedAt: null, lastReviewed: now });
  } catch (e) {
    throw new Refused((e as Error).message);
  }
  return { outcome: outcome as Evaluated["outcome"], card, company, metal, underlying };
}

/** The statements that store a checked draft as ruling `id`. Nothing is approved here. */
export function storeDraft(db: D1Database, { catalog, reviewType, supersedes }: DraftContext, b: DraftBody, { outcome, card, company, metal, underlying }: Evaluated, id: string, now: string): D1PreparedStatement[] {
  // The exact wording each answer was given to, kept with the ruling (rule wording can change later).
  const wording = new Map<string, string>();
  for (const checks of Object.values(catalog.sections)) for (const ch of checks) wording.set(ch.id, ch.question);
  const allAnswers: Record<string, Answer> = { ...b.answers };
  for (const r of b.rewards ?? []) Object.assign(allAnswers, r.answers);
  if (b.feature) Object.assign(allAnswers, b.feature.answers);
  return [
    db.prepare(
      `INSERT INTO rulings (id, asset_id, criteria_version, status, code, class, confidence, review_type, deciding_check, deciding_question,
         checks_structured, send_to_scholar, card_url, prepared_at, supersedes, created_at, briefing)
       VALUES (?, ?, '1.0', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, b.assetId, outcome.status, outcome.code, b.section, b.confidence, reviewType, outcome.decidingCheckId,
      (outcome.decidingCheckId && wording.get(outcome.decidingCheckId)) ?? null,
      outcome.sendToScholar ? 1 : 0, b.cardUrl?.trim() || null, now, supersedes, now,
      JSON.stringify({ project: b.briefing!.project!.trim(), token: b.briefing!.token!.trim(),
        findings: b.briefing!.findings!.filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim()),
        uncertain: (b.briefing!.uncertain ?? []).filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim()),
        reasoning: b.briefing!.reasoning!.trim(),
        ...(b.briefing!.otherSide?.point ? { otherSide: { point: b.briefing!.otherSide.point.trim(), serious: b.briefing!.otherSide.serious === true } } : {}) })),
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
  ];
}

/** A copy sent for its own ruling is linked to it, whatever the result. */
export async function linkCopy(db: D1Database, b: DraftBody) {
  if (b.section === "WRAP" && b.underlyingAssetId) await linkOwnAsset(db, b.assetId, b.underlyingAssetId, b.networks ?? []);
}
