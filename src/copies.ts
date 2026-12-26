/**
 * Bridged and wrapped copies of an asset (token identity, design of 17 December 2026, PR 2 of 4).
 *
 * A copy (WETH, USDC.e, a Binance-Peg token) counts as its original asset only when the Scholar decides that its
 * backing is held by a bridge contract or the issuer, can be verified, and the copy adds no feature such as yield.
 * Otherwise it needs its own ruling. The AI Analyst prepares each check; the engine never decides one by itself.
 */
import { chainIdFor, isSwapChainId, SWAP_CHAINS } from "./chains";
import { Refused } from "./review/approve";

/** `native`: a chain's own coin that is another chain's asset (ETH on Arbitrum, Optimism, Base). Stored as bridged, marked native. */
export const COPY_KINDS = ["bridged", "wrapped", "wrapped_native", "native"] as const;
/** The protocol's address for a chain's native coin. */
export const NATIVE_ADDRESS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

/**
 * Copies the Scholar asked to be checked first (18 December 2026), in his order: the protocol routes through them.
 * A target is done once a copy with that ticker, of an original with that ticker, exists on one of its chains. A target
 * that names an `address` is done once that contract is recorded on one of its chains, under whatever name.
 * The tickers only order the AI Analyst's list; each copy is still tied to its original by the original's SCCF id.
 */
export const PRIORITY_COPIES = [
  { label: "WETH (wrapped ether)", originalTicker: "ETH", copyTicker: "WETH", kind: "wrapped_native", chainIds: [1, 10, 8453, 42161] },
  { label: "WETH on Polygon (ether bridged through the Polygon PoS bridge)", originalTicker: "ETH", copyTicker: "WETH", kind: "bridged", chainIds: [137] },
  { label: "WBNB (wrapped BNB)", originalTicker: "BNB", copyTicker: "WBNB", kind: "wrapped_native", chainIds: [56] },
  { label: "WPOL (wrapped POL)", originalTicker: "POL", copyTicker: "WPOL", kind: "wrapped_native", chainIds: [137] },
  { label: "Native ETH on Arbitrum, Optimism and Base (bridged through each rollup's bridge)", originalTicker: "ETH", copyTicker: "ETH", kind: "native", chainIds: [10, 8453, 42161] },
  { label: "USDC.e (bridged USDC)", originalTicker: "USDC", copyTicker: "USDC.E", kind: "bridged", chainIds: [10, 137, 42161] },
  { label: "USDT0", originalTicker: "USDT", copyTicker: "USDT0", kind: "bridged", chainIds: [10, 137, 42161] },
  { label: "USDbC (USD Base Coin)", originalTicker: "USDC", copyTicker: "USDBC", kind: "bridged", chainIds: [8453] },
  { label: "cbBTC (Coinbase wrapped BTC)", originalTicker: "BTC", copyTicker: "CBBTC", kind: "wrapped", chainIds: [1, 8453, 42161] },
  { label: "Binance-Peg Ethereum (ETH on BNB Chain)", originalTicker: "ETH", copyTicker: "ETH", kind: "bridged", chainIds: [56] },
  { label: "Binance-Peg USD Coin (USDC on BNB Chain)", originalTicker: "USDC", copyTicker: "USDC", kind: "bridged", chainIds: [56] },
  { label: "Binance-Peg BSC-USD (USDT on BNB Chain)", originalTicker: "USDT", copyTicker: "USDT", kind: "bridged", chainIds: [56] },
  { label: "Binance-Peg Dai (DAI on BNB Chain)", originalTicker: "DAI", copyTicker: "DAI", kind: "bridged", chainIds: [56] },
  { label: "BTCB (Binance-Peg Bitcoin on BNB Chain)", originalTicker: "BTC", copyTicker: "BTCB", kind: "bridged", chainIds: [56] },
  // Added 25 December 2026: the versions people trade; the protocol refuses LINK on both chains until they are decided.
  { label: "LINK on BNB Chain from the BNB Chain bridge (0xf8a0bf9cf54bb92f17374d9e9a321e6a111a51bd; not Chainlink's own contract 0x404460c6a5ede2d891e8297795264fde62adbb75)", originalTicker: "LINK", copyTicker: "LINK", kind: "bridged", chainIds: [56], address: "0xf8a0bf9cf54bb92f17374d9e9a321e6a111a51bd" },
  { label: "LINK on Polygon from the Polygon PoS bridge (0x53e0bca35ec356bd5dddfebbd1fc0fd03fabad39; not Chainlink's own contract 0xb0897686c545045afc77cf20ec7a532e3120e0f1)", originalTicker: "LINK", copyTicker: "LINK", kind: "bridged", chainIds: [137], address: "0x53e0bca35ec356bd5dddfebbd1fc0fd03fabad39" },
  // Added 25 December 2026: BitGo's older cross-chain version. BitGo is leaving LayerZero for Chainlink CCIP, so its exit must be checked.
  { label: "WBTC on BNB Chain and Base, BitGo's LayerZero version (0x0555e30da8f98308edb960aa94c0db47230d2b9c on both; not WBTC's new own contract on BNB Chain, 0x39665e85a68a4d7328b8799135e2ff301a0ca86f). BitGo announced on 4 August 2026 that it is leaving LayerZero, and on the BOB network this version could no longer leave after 15 December 2026. Find out for each chain whether holders can still move or redeem it, and whether the WBTC locked behind it can be verified; if the two chains differ, submit them as two copies", originalTicker: "WBTC", copyTicker: "WBTC", kind: "bridged", chainIds: [8453, 56], address: "0x0555e30da8f98308edb960aa94c0db47230d2b9c" },
  // Added 25 December 2026: the protocol's test finds it blocks the most routes on Optimism.
  { label: "USDT on Optimism, the older bridged version (0x94b008aa00579c1307b0ef2c499ad98a8ce58e58; not USDT0, 0x01bff41798a0bcf287b996046ca68b395dbc1071, already decided). Find out who holds the USDT behind it, whether holders can still move it back to Ethereum, and whether it is being replaced by USDT0", originalTicker: "USDT", copyTicker: "USDT", kind: "bridged", chainIds: [10], address: "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58" },
] as const;
export const HELD_BY = ["bridge contract", "issuer", "custodian"] as const;
const TRI = ["yes", "no", "not_found"] as const;
export type CopyKind = (typeof COPY_KINDS)[number];
export type HeldBy = (typeof HELD_BY)[number];
type Tri = (typeof TRI)[number];

/**
 * Assets surveyed first: routing tokens, then those with an address in the protocol's whitelist that the Screener does
 * not list and that may be a bridged copy (from whitelist v2.1.0, 18 December 2026).
 */
export const PRIORITY_TICKERS = ["ETH", "BNB", "POL", "USDC", "USDT", "DAI", "BTC",
  "ATOM", "CRV", "APE", "WBTC", "FRAX", "TON", "ICP", "JITOSOL", "XCN", "COW", "CC", "ACU", "ESP"];
/** Assets offered for a copy survey per AI Analyst run. */
export const SURVEY_BATCH = 10;
/**
 * While more copy checks than this wait for the Checker, no new assets are offered for a survey (the Scholar's decision,
 * 23 December 2026). Returned copies and the ones he asked for first are never held back.
 */
export const SURVEY_PAUSE_OVER = 10;

export interface CopySubmission {
  copyId?: string;
  originalAssetId?: string;
  name?: string;
  ticker?: string;
  kind?: string;
  backingHeldBy?: string;
  backingName?: string;
  backingVerifiable?: string;
  addedFeature?: string;
  chainIds?: unknown;
  addresses?: unknown;
  summary?: string;
  evidence?: unknown;
  separateCopy?: unknown;
}

export interface CheckFacts { backing_held_by: HeldBy; backing_verifiable: Tri; added_feature: Tri }

/**
 * What the facts point to, shown to the Scholar beside each check. Only a suggestion: he decides every copy.
 * Under decision 2, a copy inherits only when its backing is verifiable and it adds no feature; lost or unverifiable
 * backing, or an added feature, needs the copy's own ruling.
 */
export function suggestion(k: CheckFacts): { outcome: "inherits" | "own_ruling" | "judgment"; reason: string } {
  if (k.added_feature === "yes") return { outcome: "own_ruling", reason: "It adds a feature (such as yield), which needs its own ruling." };
  if (k.backing_verifiable === "no") return { outcome: "own_ruling", reason: "Its backing cannot be verified." };
  if (k.added_feature === "not_found") return { outcome: "judgment", reason: "Whether it adds a feature could not be found." };
  if (k.backing_verifiable === "not_found") return { outcome: "judgment", reason: "Whether its backing can be verified could not be found." };
  if (k.backing_held_by === "custodian") return { outcome: "judgment", reason: "Its backing is held by a custodian: your judgment whether that is verifiable enough." };
  return { outcome: "inherits", reason: `Backed by the ${k.backing_held_by}, verifiable, no added feature.` };
}

const HEX = /^0x[0-9a-fA-F]{40}$/;
const WEB = /^https:\/\/[^\s"'<>]+$/i;
const DATE = /^\d{4}-\d{2}-\d{2}/;

/** Checks a submission; returns what is wrong, or the cleaned values. */
export function validateCopy(b: CopySubmission): { error: string } | { value: Clean } {
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const originalAssetId = str(b.originalAssetId), name = str(b.name), ticker = str(b.ticker), backingName = str(b.backingName), summary = str(b.summary);
  if (!originalAssetId) return { error: "originalAssetId is required: the SCCF id of the asset this token copies" };
  if (!name || !ticker) return { error: "name and ticker are required, as the copy is known (e.g. \"Bridged USDC\", \"USDC.e\")" };
  if (!COPY_KINDS.includes(b.kind as CopyKind)) return { error: `kind must be one of ${COPY_KINDS.join(", ")}` };
  if (!HELD_BY.includes(b.backingHeldBy as HeldBy)) return { error: `backingHeldBy must be one of ${HELD_BY.join(", ")}` };
  if (!backingName) return { error: "backingName is required: the bridge, issuer or custodian holding the backing" };
  if (!TRI.includes(b.backingVerifiable as Tri)) return { error: "backingVerifiable must be yes, no or not_found" };
  if (!TRI.includes(b.addedFeature as Tri)) return { error: "addedFeature must be yes, no or not_found" };
  if (!summary || summary.length > 600) return { error: "summary is required: one to three plain sentences for the Scholar, at most 600 characters" };
  const chainIds = Array.isArray(b.chainIds) ? [...new Set(b.chainIds.map(Number))] : [];
  if (chainIds.length === 0 || !chainIds.every((id) => Number.isInteger(id) && isSwapChainId(id)))
    return { error: "chainIds must list the swap chains where this copy exists: 1, 10, 56, 137, 8453, 42161" };
  const addresses: { chainId: number; address: string }[] = [];
  for (const a of Array.isArray(b.addresses) ? b.addresses : []) {
    const chainId = Number((a as any)?.chainId), address = str((a as any)?.address);
    if (!chainIds.includes(chainId)) return { error: `addresses: chainId ${String((a as any)?.chainId)} is not in chainIds` };
    if (!HEX.test(address)) return { error: `addresses: ${address || "(empty)"} is not a contract address (0x and 40 hex characters)` };
    addresses.push({ chainId, address: address.toLowerCase() });
  }
  if (b.kind === "native" ? addresses.some((a) => a.address !== NATIVE_ADDRESS) : addresses.some((a) => a.address === NATIVE_ADDRESS))
    return { error: b.kind === "native" ? `addresses: a native coin's address is ${NATIVE_ADDRESS}` : `addresses: ${NATIVE_ADDRESS} is only for kind native` };
  const missing = chainIds.filter((id) => !addresses.some((a) => a.chainId === id));
  if (missing.length) return { error: `addresses: give the contract address found for chain ${missing.join(", ")}` };
  const evidence: { text: string; sourceUrl: string; accessedAt: string }[] = [];
  for (const e of Array.isArray(b.evidence) ? b.evidence : []) {
    const text = str((e as any)?.text), sourceUrl = str((e as any)?.sourceUrl), accessedAt = str((e as any)?.accessedAt);
    if (!text || !WEB.test(sourceUrl) || !DATE.test(accessedAt))
      return { error: "evidence: each item needs text (what the page shows), sourceUrl (https) and accessedAt (date)" };
    evidence.push({ text, sourceUrl, accessedAt });
  }
  if (new Set(evidence.map((e) => e.sourceUrl)).size < 2)
    return { error: "evidence: cite at least two different pages (for example the bridge's or issuer's docs and the contract on a block explorer)" };
  return {
    value: {
      copyId: str(b.copyId) || null, originalAssetId, name, ticker, kind: b.kind as CopyKind, backingHeldBy: b.backingHeldBy as HeldBy, backingName,
      backingVerifiable: b.backingVerifiable as Tri, addedFeature: b.addedFeature as Tri, chainIds, addresses, summary, evidence,
      separateCopy: b.separateCopy === true,
    },
  };
}
interface Clean {
  copyId: string | null; originalAssetId: string; name: string; ticker: string; kind: CopyKind; backingHeldBy: HeldBy; backingName: string;
  backingVerifiable: Tri; addedFeature: Tri; chainIds: number[]; addresses: { chainId: number; address: string }[]; summary: string;
  evidence: { text: string; sourceUrl: string; accessedAt: string }[]; separateCopy: boolean;
}

const APPROVED_STATUS = `SELECT r.status FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
  WHERE r.asset_id = ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return') ORDER BY s.at DESC LIMIT 1`;

/** Stores a copy check from the AI Analyst. A first check creates the copy; a later one (after a return) names its copyId. */
export async function submitCopyCheck(db: D1Database, v: Clean, now = new Date().toISOString()): Promise<{ copyId: string; checkId: string; status: number }> {
  if (!(await db.prepare(APPROVED_STATUS).bind(v.originalAssetId).first()))
    throw new Refused(`${v.originalAssetId} has no approved ruling: a copy can only follow an asset the Scholar has ruled on`);
  let copyId = v.copyId;
  const stmts: D1PreparedStatement[] = [];
  if (copyId) {
    const copy = await db.prepare("SELECT original_asset_id FROM copies WHERE id = ?").bind(copyId).first<{ original_asset_id: string }>();
    if (!copy) throw new Refused(`No copy ${copyId}`);
    if (copy.original_asset_id !== v.originalAssetId) throw new Refused(`${copyId} is a copy of ${copy.original_asset_id}, not ${v.originalAssetId}`);
    const waiting = await db.prepare(
      "SELECT k.id FROM copy_checks k WHERE k.copy_id = ? AND NOT EXISTS (SELECT 1 FROM copy_decisions d WHERE d.check_id = k.id)",
    ).bind(copyId).first();
    if (waiting) throw new Conflict(`${copyId} already has a check waiting for the Scholar`);
  } else {
    // The contract is the copy: the same one is never recorded twice, whatever it is called.
    const same = await db.prepare(
      `SELECT k.copy_id AS id, c.original_asset_id AS original FROM copy_checks k JOIN copies c ON c.id = k.copy_id, json_each(k.addresses) x
       WHERE EXISTS (SELECT 1 FROM json_each(?) y WHERE json_extract(y.value, '$.chainId') = json_extract(x.value, '$.chainId')
         AND json_extract(y.value, '$.address') = LOWER(json_extract(x.value, '$.address'))) LIMIT 1`,
    ).bind(JSON.stringify(v.addresses)).first<{ id: string; original: string }>();
    if (same) throw new Conflict(same.original === v.originalAssetId ? `Already recorded as ${same.id}: resubmit with copyId ${same.id}`
      : `This contract is already recorded as ${same.id}, a copy of ${same.original}`);
    // One ticker can name several versions of a token (LINK from two bridges, 26 December 2026): each is its own copy.
    const dup = v.separateCopy ? null : await db.prepare("SELECT id FROM copies WHERE original_asset_id = ? AND UPPER(ticker) = UPPER(?) AND kind = ? AND is_native = ?")
      .bind(v.originalAssetId, v.ticker, v.kind === "native" ? "bridged" : v.kind, v.kind === "native" ? 1 : 0).first<{ id: string }>();
    if (dup) throw new Conflict(`${dup.id} has the same ticker: if this is that copy, resubmit with copyId ${dup.id}; if it is another version (another bridge or other backing), send separateCopy: true`);
    const n = await db.prepare("SELECT COUNT(*) AS n FROM copies WHERE original_asset_id = ?").bind(v.originalAssetId).first<{ n: number }>();
    copyId = `${v.originalAssetId}-C${String((n?.n ?? 0) + 1).padStart(2, "0")}`;
    stmts.push(db.prepare("INSERT INTO copies (id, original_asset_id, name, ticker, kind, is_native, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(copyId, v.originalAssetId, v.name, v.ticker, v.kind === "native" ? "bridged" : v.kind, v.kind === "native" ? 1 : 0, now));
  }
  const checkId = crypto.randomUUID();
  stmts.push(db.prepare(`INSERT INTO copy_checks (id, copy_id, backing_held_by, backing_name, backing_verifiable, added_feature, chain_ids, addresses, summary, evidence, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(checkId, copyId, v.backingHeldBy, v.backingName, v.backingVerifiable, v.addedFeature,
    JSON.stringify(v.chainIds), JSON.stringify(v.addresses), v.summary, JSON.stringify(v.evidence), now));
  await db.batch(stmts);
  return { copyId, checkId, status: v.copyId ? 200 : 201 };
}

/** A request that clashes with what is already recorded (answered 409). */
export class Conflict extends Error {}

/** A check's addresses in words, for the AI Analyst: "BNB Chain 0x…, Base 0x…". */
const addressList = (json: string) => (JSON.parse(json) as { chainId: number; address: string }[])
  .map((a) => `${SWAP_CHAINS.find((x) => x.chainId === a.chainId)?.name ?? a.chainId} ${a.address}`).join(", ");

export type Decision = "inherits" | "own_ruling" | "returned";

/** The Scholar's decision on one check. A copy that needs its own ruling becomes a token request for the AI Analyst. */
export async function decideCopy(db: D1Database, checkId: string, decision: Decision, opts: { note?: string; ownAssetId?: string; by: string }, now = new Date().toISOString()) {
  const k = await db.prepare(
    `SELECT k.id, k.copy_id, k.addresses, c.name, c.ticker, c.original_asset_id, a.name AS original_name,
       EXISTS (SELECT 1 FROM copy_decisions d WHERE d.check_id = k.id) AS decided
     FROM copy_checks k JOIN copies c ON c.id = k.copy_id JOIN assets a ON a.id = c.original_asset_id WHERE k.id = ?`,
  ).bind(checkId).first<{ id: string; copy_id: string; addresses: string; name: string; ticker: string; original_asset_id: string; original_name: string; decided: number }>();
  if (!k) throw new Refused("No such copy check");
  if (k.decided) throw new Refused(`This check of ${k.name} has already been decided`);
  const note = opts.note?.trim() || null;
  if (decision === "returned" && !note) throw new Refused("Say what the AI Analyst should check again");
  const own = decision === "own_ruling" ? opts.ownAssetId?.trim() || null : null;
  if (own) {
    if (own === k.original_asset_id) throw new Refused("The copy's own SCCF id must be a different token from its original");
    if (!(await db.prepare("SELECT 1 FROM assets WHERE id = ?").bind(own).first())) throw new Refused(`No token ${own}`);
  }
  const stmts = [db.prepare("INSERT INTO copy_decisions (check_id, copy_id, decision, own_asset_id, note, by_whom, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(k.id, k.copy_id, decision, own, note, opts.by, now)];
  if (decision === "own_ruling" && !own)
    stmts.push(db.prepare("INSERT INTO requests (id, type, text, at) VALUES (?, 'scholar-token', ?, ?)").bind(crypto.randomUUID(),
      `${k.name} (${k.ticker}): register and review it as a wrapped or bridged copy of ${k.original_name} (${k.original_asset_id}), through WRAP (copy ${k.copy_id}), listing in networks its contract addresses: ${addressList(k.addresses)}${note ? `. Note: ${note}` : ""}`, now));
  await db.batch(stmts);
}

/**
 * Gives copies that need their own ruling their own SCCF id, once a wrapped token with that ruling exists (18 December
 * 2026). The token is matched by contract address and chain, never by name: its original must be the copy's original,
 * and one of its addresses must be one of the copy's. Called for each WRAP draft, so nobody has to link them by hand.
 */
export async function linkOwnAsset(db: D1Database, assetId: string, originalAssetId: string, networks: { network: string; address: string }[], now = new Date().toISOString()): Promise<string[]> {
  const mine = new Set(networks.map((n) => `${chainIdFor(n.network)}|${n.address.trim().toLowerCase()}`));
  const open = [...(await servedCopies(db, [originalAssetId]))].flatMap(([, list]) => list)
    .filter((x) => !x.inherits && !x.ownAssetId && x.referenceAddresses.some((a) => mine.has(`${a.chainId}|${a.address.toLowerCase()}`)));
  if (open.length === 0) return [];
  await db.batch(open.map((x) => db.prepare("INSERT OR IGNORE INTO copy_own_assets (copy_id, asset_id, at) VALUES (?, ?, ?)").bind(x.copyId, assetId, now)));
  return open.map((x) => x.copyId);
}

export interface ServedCopy {
  copyId: string; name: string; ticker: string; kind: CopyKind; backingHeldBy: string; chainIds: number[];
  referenceAddresses: { chainId: number; address: string }[]; inherits: boolean; ownAssetId: string | null; approvedAt: string;
}

/**
 * Each copy's decision in force (inherits or own ruling), keyed by original asset. A newer check waiting or returned
 * does not change it until the Scholar decides. One query, however many assets.
 */
export async function servedCopies(db: D1Database, assetIds?: string[], asOf = "9999-12-31"): Promise<Map<string, ServedCopy[]>> {
  const ids = assetIds ? JSON.stringify(assetIds) : null;
  const sql = `SELECT c.id, c.original_asset_id, c.name, c.ticker, CASE WHEN c.is_native = 1 THEN 'native' ELSE c.kind END AS kind, k.backing_held_by, k.backing_name, k.chain_ids, k.addresses,
      d.decision, d.at, CASE WHEN d.decision = 'own_ruling' THEN COALESCE(d.own_asset_id,
        (SELECT o.asset_id FROM copy_own_assets o WHERE o.copy_id = c.id AND o.at <= ?1)) END AS own_asset_id
    FROM copies c JOIN copy_decisions d ON d.copy_id = c.id JOIN copy_checks k ON k.id = d.check_id
    WHERE d.id = (SELECT MAX(d2.id) FROM copy_decisions d2 WHERE d2.copy_id = c.id AND d2.decision IN ('inherits', 'own_ruling') AND d2.at <= ?1)
      ${ids ? "AND c.original_asset_id IN (SELECT value FROM json_each(?2))" : ""}
    ORDER BY c.id`;
  const rows = (await db.prepare(sql).bind(...(ids ? [asOf, ids] : [asOf])).all<Record<string, any>>()).results;
  const out = new Map<string, ServedCopy[]>();
  for (const r of rows) {
    const item: ServedCopy = {
      copyId: r.id, name: r.name, ticker: r.ticker, kind: r.kind, backingHeldBy: `${r.backing_held_by} (${r.backing_name})`,
      chainIds: JSON.parse(r.chain_ids), referenceAddresses: JSON.parse(r.addresses), inherits: r.decision === "inherits",
      ownAssetId: r.own_asset_id ?? null, approvedAt: String(r.at).slice(0, 10),
    };
    out.set(r.original_asset_id, [...(out.get(r.original_asset_id) ?? []), item]);
  }
  return out;
}

/** The AI Analyst's copy work: returned checks to redo first, then Halal assets whose copies have not been surveyed. */
export async function copyQueue(db: D1Database, limit = SURVEY_BATCH) {
  const returned = (await db.prepare(
    `SELECT c.id AS copyId, k.id AS checkId, c.name, c.ticker, c.original_asset_id AS originalAssetId, d.note, d.at AS returnedAt
     FROM copy_decisions d JOIN copies c ON c.id = d.copy_id JOIN copy_checks k ON k.id = d.check_id
     WHERE d.decision = 'returned' AND NOT EXISTS (SELECT 1 FROM copy_checks n WHERE n.copy_id = c.id AND n.created_at > k.created_at)
     ORDER BY d.at`,
  ).all()).results;
  const order = PRIORITY_TICKERS.map((t, i) => `WHEN '${t}' THEN ${i}`).join(" ");
  const unchecked = (await db.prepare(
    `SELECT COUNT(*) AS n FROM copy_checks k WHERE NOT EXISTS (SELECT 1 FROM copy_decisions d WHERE d.check_id = k.id)
       AND NOT EXISTS (SELECT 1 FROM copy_reviews v WHERE v.check_id = k.id)`,
  ).first<{ n: number }>())!.n;
  const surveyPaused = unchecked > SURVEY_PAUSE_OVER;
  const survey = surveyPaused ? [] : (await db.prepare(
    `WITH cur AS (
       SELECT r.asset_id, r.status, ROW_NUMBER() OVER (PARTITION BY r.asset_id ORDER BY s.at DESC) AS rn
       FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
       WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return'))
     SELECT a.id AS assetId, a.name, a.ticker FROM assets a JOIN cur ON cur.asset_id = a.id AND cur.rn = 1 AND cur.status = 'Halal'
     WHERE NOT EXISTS (SELECT 1 FROM copy_surveys v WHERE v.asset_id = a.id)
     ORDER BY CASE UPPER(a.ticker) ${order} ELSE ${PRIORITY_TICKERS.length} END, a.id LIMIT ?`,
  ).bind(limit).all()).results;
  // Priority copies not yet submitted (any state), in the Scholar's order. One query for all of them.
  const have = (await db.prepare(
    `SELECT UPPER(o.ticker) AS original, UPPER(c.ticker) AS copy, k.chain_ids, k.addresses
     FROM copies c JOIN assets o ON o.id = c.original_asset_id JOIN copy_checks k ON k.copy_id = c.id`,
  ).all<{ original: string; copy: string; chain_ids: string; addresses: string }>()).results
    .map((r) => ({ ...r, chains: JSON.parse(r.chain_ids) as number[], at: JSON.parse(r.addresses) as { chainId: number; address: string }[] }));
  const priority = PRIORITY_COPIES.filter((t) => !have.some((h) => "address" in t
    ? h.at.some((a) => a.address.toLowerCase() === t.address && (t.chainIds as readonly number[]).includes(a.chainId))
    : h.original === t.originalTicker && h.copy === t.copyTicker
    && h.chains.some((id) => (t.chainIds as readonly number[]).includes(id))));
  return { returned, priority, survey, surveyPaused, unchecked };
}

/** Records that the AI Analyst looked for an asset's copies on the six swap chains. */
export async function recordSurvey(db: D1Database, b: { assetId?: string; found?: unknown; note?: string }, now = new Date().toISOString()) {
  const assetId = b.assetId?.trim();
  const found = Number(b.found);
  if (!assetId) throw new Refused("assetId is required");
  if (!Number.isInteger(found) || found < 0) throw new Refused("found must be the number of copies submitted for this asset (0 if none)");
  if (!(await db.prepare("SELECT 1 FROM assets WHERE id = ?").bind(assetId).first())) throw new Refused(`No token ${assetId}`);
  await db.prepare("INSERT INTO copy_surveys (asset_id, found, note, at) VALUES (?, ?, ?, ?)").bind(assetId, found, b.note?.trim() || null, now).run();
}

/** Checks waiting for the Scholar, with the facts and the original's name, oldest first. */
export async function waitingChecks(db: D1Database) {
  return (await db.prepare(
    `SELECT k.*, c.name, c.ticker, CASE WHEN c.is_native = 1 THEN 'native' ELSE c.kind END AS kind, c.original_asset_id, a.name AS original_name, a.ticker AS original_ticker,
       v.verdict AS check_verdict, v.summary AS check_summary, v.problems AS check_problems, v.at AS check_at
     FROM copy_checks k JOIN copies c ON c.id = k.copy_id JOIN assets a ON a.id = c.original_asset_id LEFT JOIN copy_reviews v ON v.check_id = k.id
     WHERE NOT EXISTS (SELECT 1 FROM copy_decisions d WHERE d.check_id = k.id) ORDER BY k.created_at`,
  ).all<Record<string, any>>()).results;
}

/** Every decided check, newest first, for the desk's record. */
export async function decidedChecks(db: D1Database) {
  return (await db.prepare(
    `SELECT d.decision, d.note, d.own_asset_id, d.at, c.id AS copy_id, c.name, c.ticker, CASE WHEN c.is_native = 1 THEN 'native' ELSE c.kind END AS kind, c.original_asset_id, a.name AS original_name,
       k.backing_held_by, k.backing_name, k.chain_ids
     FROM copy_decisions d JOIN copies c ON c.id = d.copy_id JOIN copy_checks k ON k.id = d.check_id JOIN assets a ON a.id = c.original_asset_id
     WHERE d.by_whom != 'The Checker' ORDER BY d.id DESC`,
  ).all<Record<string, any>>()).results;
}

/**
 * Approves, in one go, every waiting check whose facts point plainly to "same as the original" (bridge contract or
 * issuer, verifiable, no added feature) and that the Checker passed. Custodial or unclear checks are never included. Two queries, however many.
 */
export async function approveSuggested(db: D1Database, by: string, now = new Date().toISOString()): Promise<number> {
  const plain = (await waitingChecks(db)).filter((k) => k.check_verdict === "passed" && suggestion(k as CheckFacts).outcome === "inherits");
  if (plain.length === 0) return 0;
  await db.batch(plain.map((k) => db.prepare("INSERT OR IGNORE INTO copy_decisions (check_id, copy_id, decision, by_whom, at) VALUES (?, ?, 'inherits', ?, ?)")
    .bind(k.id, k.copy_id, by, now)));
  return plain.length;
}
