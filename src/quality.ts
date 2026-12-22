/**
 * Data check (launch checklist stage 5, started by the Scholar on 19 December 2026): looks over every published ruling
 * for missing information, contradictions and similar tokens ruled differently. Read-only: it reports, and never changes
 * a ruling. Runs daily on its own cron, so a heavy day can never stop the self-check; the desk shows the saved result.
 */
import { loadCatalog, type Catalog } from "./catalog/load";
import { chainIdFor, servedAddress } from "./chains";
import type { Answer, Status } from "./db/types";
import { GENERIC, namesToken } from "./identity";
import { codeFitsStatus, deriveOutcome } from "./rules/derive";
import { Refused, WAITING_DRAFT } from "./review/approve";

/** fix: something is wrong or missing. look: it may be right, but someone should confirm it. */
export const CHECKS = {
  code: { level: "fix", title: "The code does not belong to the status", help: "For example, Halal with a Haram code." },
  derive: { level: "fix", title: "The recorded answers give another result", help: "The ruling's own answers, read through today's rulebook, lead to a different status or code. Either the rule changed since, or the ruling needs a redraft." },
  missing: { level: "fix", title: "Information is missing", help: "The AI Analyst completes these by itself from its backfill list." },
  address: { level: "fix", title: "A contract address is not valid for its chain", help: "On the six swap chains an address is 0x and 40 characters, or the chain's own coin." },
  shared: { level: "fix", title: "Two tokens share one contract address", help: "One of them has the other's address, or the same token is registered twice." },
  ids: { level: "fix", title: "Two tokens share one CoinGecko or CoinMarketCap id", help: "Clients would confuse the two." },
  identity: { level: "look", title: "The review never names its own token", help: "It may be the review of another token." },
  similar: { level: "look", title: "Similar tokens with different results", help: "A name in common, or for tokenized shares the same issuer's programme, but different statuses. Confirm that the difference is real." },
  answers: { level: "look", title: "Same answers, different results", help: "Two tokens of one class have exactly the same answers but not the same result." },
  ticker: { level: "look", title: "Several tokens with one ticker", help: "Usually different projects; confirm that no token is registered twice." },
  sources: { level: "look", title: "Thin sources", help: "The ruling rests on fewer than two web pages, or a \"yes\" answer cites none." },
  unrecorded: { level: "look", title: "No recorded answers", help: "Carried over from the old system without its answers, so they cannot be checked." },
  low: { level: "look", title: "Halal with Low confidence", help: "A deciding fact was not found, or the sources disagreed, when it was approved." },
  network: { level: "look", title: "A network that is not a blockchain", help: "For example, an exchange's internal ledger." },
  coingecko: { level: "look", title: "Halal token without a CoinGecko id", help: "The protocol uses the id to match the token and show its price." },
} as const satisfies Record<string, { level: "fix" | "look"; title: string; help: string }>;
export type CheckKey = keyof typeof CHECKS;

export interface TokenRef { assetId: string; rulingId: string; name: string; ticker: string; status: string; code: string }
export interface Finding { key: string; check: CheckKey; tokens: TokenRef[]; detail: string }
export interface Quality { at: string; rulings: number; findings: Finding[]; sample: TokenRef[] }

/** Rulings approved before the Checker's first run: the Scholar spot-checks 20 of them. */
export const SPOT_BEFORE = "2026-12-20T00:00:00Z";
export const SPOT = { Halal: 12, Doubtful: 4, Haram: 4 } as const;
export const QUALITY_KEPT = 30;

interface Cur {
  id: string; asset_id: string; status: Status; code: string; section: string | null; confidence: string | null; structured: number; briefing: string | null;
  name: string; ticker: string; cls: string; coingecko_id: string | null; cmc_id: string | null; approved: string;
  what: string | null; why: string | null; how: string | null; company: number; metal: number; waiting: number;
}
interface Ans { ruling_id: string; answers: string; pages: number; bare: string | null; zero: string | null }

const CUR = `cur AS (
  SELECT id, asset_id, at FROM (
    SELECT r.id, r.asset_id, s.at, ROW_NUMBER() OVER (PARTITION BY r.asset_id ORDER BY s.at DESC, r.rowid DESC) AS rn
    FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
    WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')) WHERE rn = 1)`;

/** A stable shuffle, so the spot-check sample stays the same from day to day. */
const shuffle = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h; };

/** Examines every published ruling. Four queries and the catalog. */
export async function examine(db: D1Database, now = new Date()): Promise<Quality> {
  const [cur, ans, nets] = await db.batch([
    db.prepare(`WITH ${CUR} SELECT r.id, r.asset_id, r.status, r.code, r.class AS section, r.confidence, r.checks_structured AS structured, r.briefing,
        a.name, a.ticker, a.class AS cls, a.coingecko_id, a.cmc_id, c.at AS approved, p.what, p.why, p.how,
        EXISTS (SELECT 1 FROM ruling_company x WHERE x.ruling_id = r.id) AS company, EXISTS (SELECT 1 FROM ruling_metal x WHERE x.ruling_id = r.id) AS metal,
        EXISTS (SELECT 1 FROM rulings d WHERE d.asset_id = r.asset_id AND d.created_at > r.created_at
          AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = d.id AND s.role IN ('approved', 'standing'))
          AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = d.id AND e.type = 'Return')
          AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = d.id)) AS waiting
      FROM cur c JOIN rulings r ON r.id = c.id JOIN assets a ON a.id = r.asset_id LEFT JOIN public_fields p ON p.ruling_id = r.id ORDER BY r.asset_id`),
    db.prepare(`WITH ${CUR} SELECT k.ruling_id, json_group_object(k.check_id, k.answer) AS answers,
        COUNT(DISTINCT CASE WHEN k.source_url LIKE 'http%' THEN LOWER(RTRIM(k.source_url, '/')) END) AS pages,
        GROUP_CONCAT(CASE WHEN k.answer = 'yes' AND COALESCE(k.source_url, '') = '' THEN k.check_id END, ', ') AS bare,
        MAX(CASE WHEN k.check_id = 'ZERO-1' THEN k.evidence END) AS zero
      FROM (SELECT * FROM ruling_checks WHERE ruling_id IN (SELECT id FROM cur) ORDER BY ruling_id, check_id) k GROUP BY k.ruling_id`),
    db.prepare(`WITH ${CUR} SELECT DISTINCT c.id AS ruling_id, n.network, n.address FROM cur c JOIN network_addresses n ON n.asset_id = c.asset_id
      AND (n.ruling_id = c.id OR n.ruling_id IS NULL OR (
        NOT EXISTS (SELECT 1 FROM network_addresses o WHERE o.ruling_id = c.id)
        AND EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = n.ruling_id AND s.role IN ('approved', 'standing'))
        AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = n.ruling_id AND e.type = 'Return')))`),
  ]);
  return judge(cur.results as unknown as Cur[], ans.results as unknown as Ans[],
    nets.results as unknown as { ruling_id: string; network: string; address: string }[], await loadCatalog(db, "1.0"), now);
}

function judge(cur: Cur[], answers: Ans[], nets: { ruling_id: string; network: string; address: string }[], catalog: Catalog, now: Date): Quality {
  const findings: Finding[] = [];
  const ref = (r: Cur): TokenRef => ({ assetId: r.asset_id, rulingId: r.id, name: r.name, ticker: r.ticker, status: r.status, code: r.code });
  const add = (check: CheckKey, rs: Cur[], detail: string) =>
    findings.push({ key: `${check}:${rs.map((r) => r.id).sort().join("+")}`, check, tokens: rs.map(ref), detail });
  const ansOf = new Map(answers.map((a) => [a.ruling_id, a]));
  const netsOf = new Map<string, { network: string; address: string }[]>();
  for (const n of nets) netsOf.set(n.ruling_id, [...(netsOf.get(n.ruling_id) ?? []), n]);
  const group = (key: (r: Cur) => string | null) => {
    const m = new Map<string, Cur[]>();
    for (const r of cur) { const k = key(r); if (k) m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m].filter(([, rs]) => rs.length > 1);
  };
  const differs = (rs: Cur[], by: (r: Cur) => string) => new Set(rs.map(by)).size > 1;

  const derived = new Map<string, { status: string | null; code: string | null } | null>(); // many rulings share the same answers
  const rederive = (section: string, json: string) => {
    const key = `${section}|${json}`;
    if (!derived.has(key)) {
      let out = null;
      try {
        const a = JSON.parse(json) as Record<string, Answer>;
        // Rulings older than the ZERO gate have no ZERO answers; they are read through their own table only.
        const zero = "ZERO-1" in a ? deriveOutcome(catalog, "ZERO", a) : null;
        const o = zero && (zero.status || zero.route === "WRAP") ? zero : deriveOutcome(catalog, section, a);
        out = o.route ? null : { status: o.status, code: o.code };
      } catch { out = null; }
      derived.set(key, out);
    }
    return derived.get(key)!;
  };

  const addresses = new Map<string, Cur[]>();
  for (const r of cur) {
    const a = ansOf.get(r.id);
    const own = netsOf.get(r.id) ?? [];
    if (!codeFitsStatus(r.status, r.code)) add("code", [r], `${r.status} with the code ${r.code}.`);
    const gaps = [
      ...(["what", "why", "how"] as const).filter((k) => !r[k]?.trim()).map((k) => ({ what: "what it is", why: "why this ruling", how: "how to use it" })[k]),
      ...(own.length ? [] : ["contract addresses"]),
      ...(r.status === "Check the company" && !r.company ? ["the company"] : []),
      ...(r.status === "Halal" && r.cls === "GOLD" && !r.metal ? ["the metal"] : []),
    ];
    if (gaps.length) add("missing", [r], `Missing: ${gaps.join(", ")}.${r.waiting ? " A new draft is already waiting for you." : ""}`);

    if (r.structured && a) {
      if (r.section && r.section !== "WRAP") {
        const d = rederive(r.section, a.answers);
        if (d?.status && (d.status !== r.status || (d.code && d.code !== r.code)))
          add("derive", [r], `Published: ${r.status}, ${r.code}. The answers give: ${d.status}${d.code ? `, ${d.code}` : ""}.`);
      }
      if (a.pages < 2 || a.bare) add("sources", [r], [...(a.pages < 2 ? [`${a.pages} web ${a.pages === 1 ? "page" : "pages"} cited`] : []), ...(a.bare ? [`no source for ${a.bare}`] : [])].join("; ") + ".");
    } else add("unrecorded", [r], "Its result rests on the old system's record.");

    if (r.briefing && !namesToken(r, [r.briefing, r.what, r.why, a?.zero])) add("identity", [r], "Neither its name nor its ticker appears in the briefing or the public text.");
    if (r.status === "Halal" && r.confidence === "Low") add("low", [r], "Approved with Low confidence.");
    if (r.status === "Halal" && !r.coingecko_id) add("coingecko", [r], "No CoinGecko id.");
    for (const n of own) {
      const chain = chainIdFor(n.network);
      const address = servedAddress(chain, n.address.trim());
      if (chain !== null && address !== "native" && !/^0x[0-9a-f]{40}$/.test(address)) add("address", [r], `${n.network}: ${n.address}`);
      if (/off-?chain|not withdrawable/i.test(n.network)) add("network", [r], n.network);
      if (address !== "native" && !/^0x(0{40}|e{40})$/.test(address)) {
        const k = `${chain ?? n.network.trim().toLowerCase()}|${address}`;
        const list = addresses.get(k) ?? [];
        if (!list.includes(r)) addresses.set(k, [...list, r]);
      }
    }
  }
  for (const [k, rs] of addresses) if (rs.length > 1) add("shared", rs, `Address ${k.split("|")[1]}`);
  for (const [k, rs] of group((r) => r.coingecko_id)) add("ids", rs, `CoinGecko id ${k}`);
  for (const [k, rs] of group((r) => r.cmc_id)) add("ids", rs, `CoinMarketCap id ${k}`);
  for (const [k, rs] of group((r) => r.ticker.toUpperCase())) add("ticker", rs, `Ticker ${k}.`);
  for (const [, rs] of group((r) => (r.structured && r.section && r.section !== "WRAP" && ansOf.has(r.id) ? `${r.section}|${ansOf.get(r.id)!.answers}` : null)))
    // Where the rulebook leaves the code to the token's business (an exchange or a lender), different codes are expected.
    if (differs(rs, (r) => (rederive(r.section!, ansOf.get(r.id)!.answers)?.code ? `${r.status}${r.code}` : r.status))) add("answers", rs, "Their recorded answers are identical.");
  const word = (r: Cur) => r.name.replace(/\(.*?\)/g, " ").split(/[^\p{L}\p{N}]+/u).find((w) => w.length >= 4 && !GENERIC.has(w.toLowerCase()))?.toLowerCase() ?? null;
  for (const [k, rs] of group((r) => { if (r.cls === "STOCK") return null; const w = word(r); return w && `${r.cls}|${w}`; }))
    if (differs(rs, (r) => r.status)) add("similar", rs, `Class ${k.split("|")[0]}, both named "${k.split("|")[1]}".`);

  // Tokenized shares: one issuer's programme has one legal structure, so its tokens should agree. The share itself does not
  // matter here: NVIDIA shares from two issuers can rightly differ.
  const programme = (r: Cur) => (r.cls !== "STOCK" ? null : /bstocks/i.test(r.name) ? "bStocks" : r.name.match(/\((ondo|xstock)\)/i)?.[1] ?? null);
  for (const [k, rs] of group((r) => programme(r)?.toLowerCase() ?? null)) if (differs(rs, (r) => r.status)) add("similar", rs, `All from one programme: ${programme(rs[0]) ?? k}.`);

  // One entry per check and set of rulings (a token with two bad addresses is one entry).
  const merged = new Map<string, Finding>();
  for (const f of findings) { const m = merged.get(f.key); if (m) { if (!m.detail.includes(f.detail)) m.detail += ` ${f.detail}`; } else merged.set(f.key, f); }

  const old = cur.filter((r) => r.approved < SPOT_BEFORE).sort((x, y) => shuffle(x.id) - shuffle(y.id));
  const sample = Object.entries(SPOT).flatMap(([status, n]) => old.filter((r) => r.status === status).slice(0, n)).map(ref);
  return { at: now.toISOString(), rulings: cur.length, findings: [...merged.values()], sample };
}

/** Runs the data check and saves it in job_runs (job = 'quality'), keeping the newest QUALITY_KEPT. */
export async function runQuality(db: D1Database, now = new Date()): Promise<Quality> {
  const q = await examine(db, now);
  // The spot-check list is chosen once: a ruling that leaves it (confirmed, reopened or withdrawn) is not replaced by another.
  const before = (await qualityView(db)).q?.sample;
  if (before?.length) q.sample = before;
  await db.batch([
    db.prepare("INSERT INTO job_runs (job, started_at, finished_at, ok, report) VALUES ('quality', ?, ?, 1, ?)").bind(q.at, q.at, JSON.stringify(q)),
    db.prepare("DELETE FROM job_runs WHERE job = 'quality' AND id NOT IN (SELECT id FROM job_runs WHERE job = 'quality' ORDER BY id DESC LIMIT ?)").bind(QUALITY_KEPT),
  ]);
  return q;
}

export interface Texts { what: string | null; why: string | null; how: string | null; know: string | null; deciding: string | null }
/** One row of the page: every open point about the same token (or the same group of tokens), decided together. */
export interface Row { id: string; tokens: TokenRef[]; points: Finding[]; fix: boolean }
/**
 * `rows`: what the Scholar is asked. `handled`: points that need nothing from him here, with the reason, so a token is
 * never put to him in two places (20 December 2026). `left`: spot-checks he has not decided yet.
 */
export interface QualityView {
  q: Quality | null; open: Finding[]; rows: Row[]; handled: (Finding & { why: string })[];
  left: (TokenRef & { text: Texts | null })[]; accepted: (Finding & { note: string | null })[];
}

/** Points that share a token form one row. */
export function toRows(open: Finding[]): Row[] {
  let rows: Row[] = [];
  for (const f of open) {
    const mine = rows.filter((r) => r.tokens.some((t) => f.tokens.some((x) => x.assetId === t.assetId)));
    const tokens = [...mine.flatMap((r) => r.tokens), ...f.tokens].filter((t, i, all) => all.findIndex((x) => x.assetId === t.assetId) === i);
    const points = [...mine.flatMap((r) => r.points), f];
    rows = [...rows.filter((r) => !mine.includes(r)), { id: "", tokens, points, fix: points.some((p) => CHECKS[p.check].level === "fix") }];
  }
  return rows.map((r) => ({ ...r, id: r.tokens.map((t) => t.rulingId).sort().join("+") })).sort((a, b) => Number(b.fix) - Number(a.fix));
}

/** The newest saved result, compared with the state of the desk right now. */
export async function qualityView(db: D1Database): Promise<QualityView> {
  const row = await db.prepare("SELECT report FROM job_runs WHERE job = 'quality' ORDER BY id DESC LIMIT 1").first<{ report: string }>();
  const done = new Map((await db.prepare("SELECT key, kind, note FROM quality_decisions").all<{ key: string; kind: string; note: string | null }>()).results.map((d) => [d.key, d]));
  let q: Quality | null = null;
  try { q = row ? (JSON.parse(row.report) as Quality) : null; } catch { q = null; }
  const tokens = [...(q?.findings ?? []).flatMap((f) => f.tokens), ...(q?.sample ?? [])];
  const assets = JSON.stringify([...new Set(tokens.map((t) => t.assetId))]);
  const asked = new Set<string>(), current = new Set<string>(), drafted = new Set<string>(), sent = new Set<string>(), reopened = new Set<string>();
  if (tokens.length) {
    const [cur, drafts, back, again, open] = await db.batch<{ id: string }>([
      db.prepare(`WITH ${CUR} SELECT id FROM cur WHERE asset_id IN (SELECT value FROM json_each(?))`).bind(assets),
      db.prepare(`SELECT DISTINCT r.asset_id AS id FROM rulings r WHERE r.asset_id IN (SELECT value FROM json_each(?)) AND ${WAITING_DRAFT}`).bind(assets),
      db.prepare(`SELECT DISTINCT q.asset_id AS id FROM questions q WHERE q.asset_id IN (SELECT value FROM json_each(?)) AND q.answer IS NOT NULL
        AND (q.question LIKE 'Returned by the %' OR q.question LIKE 'Reopened by the Scholar%')
        AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.asset_id = q.asset_id AND n.created_at > q.answered_at)`).bind(assets),
      db.prepare("SELECT DISTINCT q.ruling_id AS id FROM questions q WHERE q.asset_id IN (SELECT value FROM json_each(?)) AND q.question LIKE 'Reopened by the Scholar%'").bind(assets),
      db.prepare("SELECT DISTINCT q.asset_id AS id FROM questions q WHERE q.asset_id IN (SELECT value FROM json_each(?)) AND q.answer IS NULL").bind(assets),
    ]);
    const fill = (set: Set<string>, r: D1Result<{ id: string }>) => r.results.forEach((x) => set.add(x.id));
    fill(current, cur); fill(drafted, drafts); fill(sent, back); fill(reopened, again); fill(asked, open);
  }
  // A point about a ruling that has since been replaced or withdrawn is over, even before the next run says so.
  const live = (q?.findings ?? []).filter((f) => f.tokens.every((t) => current.has(t.rulingId)));
  const why = (f: Finding) =>
    f.tokens.some((t) => asked.has(t.assetId)) ? "a question on it is waiting; decide it there"
      : f.tokens.some((t) => drafted.has(t.assetId)) ? "a new draft is waiting; decide it in the Inbox"
      : f.tokens.some((t) => sent.has(t.assetId)) ? "being redrafted"
      : f.check === "missing" ? "the AI Analyst is completing it" : null;
  const undecided = live.filter((f) => !done.has(f.key)).map((f) => ({ ...f, why: why(f) }));
  const open = undecided.filter((f) => !f.why).map(({ why: _, ...f }) => f);
  const left = (q?.sample ?? []).filter((s) => !done.has(`spot:${s.rulingId}`) && !reopened.has(s.rulingId)
    && current.has(s.rulingId) && !asked.has(s.assetId) && !drafted.has(s.assetId) && !sent.has(s.assetId));
  const texts = new Map(left.length ? (await db.prepare(
    `SELECT r.id, r.deciding_question AS deciding, p.what, p.why, p.how, p.know FROM rulings r LEFT JOIN public_fields p ON p.ruling_id = r.id WHERE r.id IN (SELECT value FROM json_each(?))`,
  ).bind(JSON.stringify(left.map((s) => s.rulingId))).all<Texts & { id: string }>()).results.map((t) => [t.id, t]) : []);
  return {
    q, open, rows: toRows(open),
    handled: undecided.filter((f): f is Finding & { why: string } => !!f.why),
    left: left.map((s) => ({ ...s, text: texts.get(s.rulingId) ?? null })),
    accepted: live.filter((f) => done.has(f.key)).map((f) => ({ ...f, note: done.get(f.key)!.note })),
  };
}

/** The Scholar accepts every open point of one row, or confirms a spot-checked ruling. Changes no ruling. */
export async function decideQuality(db: D1Database, f: { row?: string; spot?: string; note?: string }, by: string, now = new Date().toISOString()) {
  const v = await qualityView(db);
  const note = f.note?.trim() || null;
  const save = (key: string, kind: string) => db.prepare("INSERT OR IGNORE INTO quality_decisions (key, kind, note, by_whom, at) VALUES (?, ?, ?, ?, ?)").bind(key, kind, note, by, now);
  if (f.spot) {
    if (!v.left.some((s) => s.rulingId === f.spot)) throw new Refused("This ruling is not waiting in the spot-check list: it was confirmed or sent for redrafting already");
    await save(`spot:${f.spot}`, "spot_ok").run();
    return;
  }
  const keys = (v.rows.find((r) => r.id === f.row)?.points ?? []).map((p) => p.key);
  if (!keys.length) throw new Refused("This point is no longer open. Go back and refresh the page.");
  await db.batch(keys.map((k) => save(k, "accepted")));
}
