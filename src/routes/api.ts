import { Hono } from "hono";
import { hashKey } from "../auth/keys";
import { footerFor, type PublicCard } from "../public/build";
import type { Bindings } from "../index";
import { chainIdFor, isSwapChainId, servedAddress, SWAP_CHAINS } from "../chains";
import { servedCopies, type ServedCopy } from "../copies";
import { strictness, wrapLinks, type Link } from "../wraplinks";

const POWERED_BY = "Najm Screener";
const DISCLAIMER = "Preliminary: prepared with AI and not yet reviewed by a Shariah Scholar; it may contain errors.";
const STATUSES = ["Halal", "Doubtful", "Haram", "Haram: not an asset", "Check the company"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z)?$/;
/**
 * A date or UTC timestamp as the database compares it (as text, with three digits of milliseconds), or null when it does
 * not exist (31 February). Without the milliseconds, "…12Z" would sort after "…12.700Z" and that change would be skipped.
 */
function moment(raw: string): string | null {
  if (!MOMENT.test(raw)) return null;
  const at = new Date(DATE.test(raw) ? `${raw}T00:00:00Z` : raw);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== raw.slice(0, 10) ? null : at.toISOString();
}
/** Requests one client may make per day (UTC). A daily sync needs a handful. */
export const DAILY_LIMIT = 1000;
/**
 * A response counts as one request, plus one for every 50 records in it: a full list reads thousands of database rows,
 * and the daily allowance of rows is shared by every client and the desk.
 */
export const RECORDS_PER_REQUEST = 50;
const RECORD_VERSION = "1";

/** `only` narrows to some assets inside the ranking, so the database never ranks every token to answer about one. */
const SIGNED = (only: string) => `
  SELECT r.id, r.asset_id, r.status, r.prepared_at, r.created_at, s.at AS signed_at,
         ROW_NUMBER() OVER (PARTITION BY r.asset_id ORDER BY s.at DESC) AS rn
  FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
  WHERE s.at <= ?1 ${only}
    AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return' AND e.at <= ?1)`;
const DRAFTS = (only: string) => `
  SELECT r.id, r.asset_id, r.status, r.prepared_at, r.created_at, NULL AS signed_at,
         ROW_NUMBER() OVER (PARTITION BY r.asset_id ORDER BY r.created_at DESC) AS rn
  FROM rulings r
  WHERE NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = r.id AND s.role IN ('approved', 'standing')) ${only}
    AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
    AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = r.id)`;
/** When a later approved ruling of the token was withdrawn (as of ?1): the moment this earlier one came back into force. */
const RESTORED = `(SELECT MAX(e.at) FROM events e JOIN signatures z ON z.ruling_id = e.ruling_id AND z.role IN ('approved', 'standing')
  WHERE e.asset_id = x.asset_id AND e.type = 'Return' AND e.at <= ?1 AND e.ruling_id != x.id AND z.at > x.signed_at) AS restored_at`;
const COLS = `x.id, x.asset_id, x.status, x.prepared_at, x.created_at, x.signed_at, a.name, a.ticker, a.class, a.coingecko_id, a.next_review,
  p.card_json, p.what, p.why, p.how, p.know, rc.name AS company_name, rc.stock_ticker AS company_ticker, rc.exchange AS company_exchange, rm.metal`;

interface Row {
  id: string; asset_id: string; status: string; prepared_at: string | null; created_at: string; signed_at: string | null;
  name: string; ticker: string; class: string; coingecko_id: string | null; next_review: string | null; card_json: string | null;
  what: string | null; why: string | null; how: string | null; know: string | null;
  company_name: string | null; company_ticker: string | null; company_exchange: string | null; metal: string | null;
  restored_at?: string | null;
}
interface AddressRow { asset_id: string; ruling_id: string | null; network: string; address: string; verified: number; approved: number }
type Networks = Map<string, AddressRow[]>;
type Copies = Map<string, ServedCopy[]>;
/** Whether an address row came from a ruling the Scholar approved (and did not withdraw), or predates per-ruling addresses. */
const ADDRESS_APPROVED = `(n.ruling_id IS NULL OR (
  EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = n.ruling_id AND s.role IN ('approved', 'standing'))
  AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = n.ruling_id AND e.type = 'Return')))`;

/**
 * The addresses shown with a record: those submitted with that ruling. A record whose ruling submitted none (older
 * rulings) shows the addresses of the token's earlier approved rulings instead. A waiting or returned draft's
 * addresses are never shown with an approved record. `verified` stays false until addresses are checked on-chain.
 */
function addressesFor(rows: AddressRow[], rulingId: string) {
  const own = rows.filter((n) => n.ruling_id === rulingId);
  const chosen = own.length ? own : rows.filter((n) => n.approved === 1);
  const seen = new Set<string>();
  return chosen.map((n) => {
    const chainId = chainIdFor(n.network);
    return { network: n.network, chainId, address: servedAddress(chainId, n.address), verified: n.verified === 1 };
  }).filter((n) => {
    // The same address under two names for one swap chain ("Ethereum" and "ERC-20") is shown once.
    const k = `${n.chainId ?? n.network.toLowerCase()}|${n.address.toLowerCase()}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
}

/** The standard ruling record, version 1: the only shape that leaves the engine. No codes, checks, trust rating or market data. */
function present(r: Row, networks: Networks, copies: Copies) {
  const card = (r.card_json ? JSON.parse(r.card_json) : {}) as Partial<PublicCard>;
  const approvedAt = r.signed_at ? r.signed_at.slice(0, 10) : null;
  const lastReviewed = (r.prepared_at ?? r.created_at).slice(0, 10);
  return {
    recordVersion: RECORD_VERSION, rulingId: r.id,
    assetId: r.asset_id, name: r.name, ticker: r.ticker, coingeckoId: r.coingecko_id, networks: addressesFor(networks.get(r.asset_id) ?? [], r.id),
    copies: copies.get(r.asset_id) ?? [], class: r.class,
    status: card.statusLabel ?? r.status, usageLine: card.usageLine ?? null,
    summary: { whatItIs: r.what, why: r.why, howToUse: r.how, thingsToKnow: r.know },
    // Tokenized shares ruled "Check the company": the company, for a Shariah stock-screening service. Null otherwise.
    company: r.company_name ? { name: r.company_name, stockTicker: r.company_ticker, exchange: r.company_exchange } : null,
    // Gold and silver tokens: the metal. Two tokens of the same metal are never swapped directly for each other.
    metal: r.metal,
    tiles: card.tiles ?? [], activity: card.activity ?? null,
    approvedAt, lastReviewed, nextReview: approvedAt ? r.next_review : null, updatedAt: r.restored_at && r.signed_at && r.restored_at > r.signed_at ? r.restored_at : r.signed_at ?? r.created_at,
    preliminary: !approvedAt, ...(approvedAt ? {} : { disclaimer: DISCLAIMER }),
    footer: footerFor(approvedAt, lastReviewed), criteria: "SCCF 1.0",
  };
}
type Item = ReturnType<typeof present> & { lastApproved?: { status: string; approvedAt: string | null }; inheritsFrom?: string };

/**
 * A wrapped or bridged copy with its own ruling follows its original's current ruling (Scholar's decision, 17 December
 * 2026). Without an added feature it shows the original's status; with one, the stricter of its own and the original's.
 * When the copy's own approved text no longer matches, the original's approved texts are shown, except "What it is",
 * which stays the copy's own; nothing new is written. A copy without a feature whose original has no published ruling
 * is not served ("Not yet rated"), until the original is ruled again.
 */
function follow(copy: Item, original: Item | undefined, link: Link): Item | null {
  if (!original) return link.hasFeature ? copy : null;
  const own = strictness(copy.status), theirs = strictness(original.status);
  const borrow = link.hasFeature ? theirs > own : theirs !== own;
  if (!borrow) return link.hasFeature ? copy : { ...copy, inheritsFrom: original.assetId };
  const ownWhat = copy.tiles.find((t: any) => t?.title === "What it is");
  return {
    ...copy, inheritsFrom: original.assetId,
    status: original.status, usageLine: original.usageLine,
    summary: { ...original.summary, whatItIs: copy.summary.whatItIs },
    tiles: original.tiles.map((t: any) => (t?.title === "What it is" && ownWhat ? ownWhat : t)) as Item["tiles"],
    activity: original.activity, approvedAt: original.approvedAt, lastReviewed: original.lastReviewed, footer: original.footer,
    updatedAt: original.updatedAt > copy.updatedAt ? original.updatedAt : copy.updatedAt,
  };
}

/** A wrapped copy of a gold or silver token carries its original's metal, whether or not its status follows. */
const withMetal = (copy: Item, original: Item | undefined): Item => (original?.metal ? { ...copy, metal: original.metal } : copy);

/**
 * The record in force for each asset: the newest approval (as of `asOf`), or for a preliminary client a newer draft.
 * `assetIds` narrows it to some assets. Always a fixed number of database queries (at most five), however many assets,
 * because the free plan allows only 50 queries per request.
 */
async function currentRulings(db: D1Database, opts: { asOf?: string; preliminary: boolean; assetIds?: string[] }): Promise<Item[]> {
  if (opts.assetIds && opts.assetIds.length === 0) return [];
  const asOf = opts.asOf ? `${opts.asOf}T23:59:59.999Z` : "9999-12-31";
  const links = await wrapLinks(db, asOf);
  // A copy's original is read too, even when only the copy was asked for.
  const wanted = opts.assetIds ? new Set(opts.assetIds) : null;
  const scope = opts.assetIds ? [...new Set([...opts.assetIds, ...opts.assetIds.flatMap((id) => (links.has(id) ? [links.get(id)!.originalAssetId] : []))])] : undefined;
  const ids = scope ? JSON.stringify(scope) : null;
  const only = (col: string, param: string) => (ids ? `AND ${col} IN (SELECT value FROM json_each(${param}))` : "");
  const signedRows = (await db.prepare(`SELECT ${COLS}, ${RESTORED} FROM (${SIGNED(only("r.asset_id", "?2"))}) x JOIN assets a ON a.id = x.asset_id LEFT JOIN public_fields p ON p.ruling_id = x.id LEFT JOIN ruling_company rc ON rc.ruling_id = x.id LEFT JOIN ruling_metal rm ON rm.ruling_id = x.id
      WHERE x.rn = 1 ORDER BY x.asset_id`).bind(...(ids ? [asOf, ids] : [asOf])).all<Row>()).results;
  const nets: Networks = new Map();
  const addr = db.prepare(`SELECT n.asset_id, n.ruling_id, n.network, n.address, n.verified, ${ADDRESS_APPROVED} AS approved
    FROM network_addresses n WHERE 1 = 1 ${only("n.asset_id", "?1")} ORDER BY n.network, n.address`);
  for (const n of (await (ids ? addr.bind(ids) : addr).all<AddressRow>()).results)
    nets.set(n.asset_id, [...(nets.get(n.asset_id) ?? []), n]);
  const copies = await servedCopies(db, scope, asOf);
  const signed = new Map(signedRows.map((r) => [r.asset_id, r]));
  const approved = new Map<string, Item>([...signed].map(([k, r]) => [k, present(r, nets, copies)]));
  const items = new Map<string, Item>();
  for (const [k, item] of approved) {
    const link = links.get(k);
    const original = link && item.class === "WRAP" ? approved.get(link.originalAssetId) : undefined;
    const shown = link && item.class === "WRAP" ? follow(withMetal(item, original), original, link) : item;
    if (shown) items.set(k, shown);
  }
  // On a past date, the next review date held then is not recorded; today's would mislead.
  if (opts.asOf) for (const item of items.values()) item.nextReview = null;
  if (opts.preliminary && !opts.asOf) {
    const drafts = db.prepare(`SELECT ${COLS} FROM (${DRAFTS(only("r.asset_id", "?1"))}) x JOIN assets a ON a.id = x.asset_id LEFT JOIN public_fields p ON p.ruling_id = x.id LEFT JOIN ruling_company rc ON rc.ruling_id = x.id LEFT JOIN ruling_metal rm ON rm.ruling_id = x.id
      WHERE x.rn = 1 ORDER BY x.asset_id`);
    for (const d of (await (ids ? drafts.bind(ids) : drafts).all<Row>()).results) {
      const s = signed.get(d.asset_id);
      if (s && s.created_at >= d.created_at) continue;
      const item: Item = present(d, nets, copies);
      if (s) item.lastApproved = { status: present(s, nets, copies).status, approvedAt: present(s, nets, copies).approvedAt };
      items.set(d.asset_id, item);
    }
  }
  return [...items.values()].filter((r) => !wanted || wanted.has(r.assetId)).sort((a, b) => a.assetId.localeCompare(b.assetId));
}

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** A CSV cell. Text a spreadsheet would run as a formula (starting with = + - @, tab or return) gets a leading apostrophe. */
const csvCell = (v: unknown) => {
  const text = String(v ?? "");
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
};

export const api = new Hono<{ Bindings: Bindings; Variables: { preliminary: boolean; clientId: string; records?: number } }>();

/** Whatever goes wrong, the client gets the promised JSON shape and a hint when to try again; the cause stays in the log. */
api.onError((e, c) => {
  console.error(JSON.stringify({ api: c.req.path, error: (e as Error).message }));
  c.header("Retry-After", "300");
  return c.json({ error: "The service is temporarily unavailable; keep using your stored copy and try again later", poweredBy: POWERED_BY }, 503);
});

// Rulings are never kept by a cache on the way: a withdrawn ruling must not be served again.
api.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  if (c.res.status === 429) c.header("Retry-After", String(Math.ceil((86_400_000 - (Date.now() % 86_400_000)) / 1000)));
});

api.use("*", async (c, next) => {
  const key = c.req.header("X-API-Key");
  const db = c.env.DB;
  const client = key && (await db.prepare("SELECT id, preliminary FROM api_clients WHERE key_hash = ? AND revoked_at IS NULL")
    .bind(await hashKey(key)).first<{ id: string; preliminary: number }>());
  if (!client) return c.json({ error: "A valid X-API-Key header is required", poweredBy: POWERED_BY }, 401);
  const now = new Date().toISOString();
  const day = now.slice(0, 10);
  // Counted and checked in one statement, so requests sent at the same moment cannot pass the limit together.
  const [counted] = await db.batch([
    db.prepare(`INSERT INTO api_usage (client_id, day, requests) VALUES (?1, ?2, 1)
      ON CONFLICT (client_id, day) DO UPDATE SET requests = requests + 1 WHERE requests < ?3 RETURNING requests`).bind(client.id, day, DAILY_LIMIT),
    db.prepare("UPDATE api_clients SET last_used_at = ? WHERE id = ?").bind(now, client.id),
  ]);
  if (counted.results.length === 0)
    return c.json({ error: `This key has reached its daily limit of ${DAILY_LIMIT} requests; try again after 00:00 UTC`, poweredBy: POWERED_BY }, 429);
  c.set("preliminary", client.preliminary === 1);
  c.set("clientId", client.id);
  await next();
  const extra = Math.floor((c.get("records") ?? 0) / RECORDS_PER_REQUEST);
  if (extra) await db.prepare("UPDATE api_usage SET requests = requests + ? WHERE client_id = ? AND day = ?").bind(extra, client.id, day).run();
});

api.get("/rulings", async (c) => {
  const status = c.req.query("status");
  const cls = c.req.query("class");
  if (status && !STATUSES.includes(status)) return c.json({ error: `status must be one of ${STATUSES.join(", ")}`, poweredBy: POWERED_BY }, 400);
  let rulings = await currentRulings(c.env.DB, { preliminary: c.get("preliminary") });
  c.set("records", rulings.length); // what was read, whatever the filters leave
  // "Haram" also finds "Haram: not an asset"; the longer status finds only itself.
  if (status) rulings = rulings.filter((r) => r.status === status || (status === "Haram" && r.status === "Haram: not an asset"));
  if (cls) rulings = rulings.filter((r) => r.class === cls.trim().toUpperCase());
  return c.json({ poweredBy: POWERED_BY, count: rulings.length, rulings });
});

api.get("/assets/:id", async (c) => {
  const [ruling] = await currentRulings(c.env.DB, { preliminary: c.get("preliminary"), assetIds: [c.req.param("id")] });
  if (!ruling) {
    const known = await c.env.DB.prepare("SELECT 1 FROM assets WHERE id = ?").bind(c.req.param("id")).first();
    return c.json({ error: known ? "Not yet rated: this token has no published ruling" : "Unknown assetId", known: !!known, poweredBy: POWERED_BY }, 404);
  }
  return c.json({ poweredBy: POWERED_BY, ruling });
});

api.get("/assets/:id/on/:date", async (c) => {
  const date = c.req.param("date");
  if (!DATE.test(date) || !moment(date)) return c.json({ error: "date must be a real date, YYYY-MM-DD", poweredBy: POWERED_BY }, 400);
  if (date > new Date().toISOString().slice(0, 10)) return c.json({ error: "date is in the future (dates are UTC)", poweredBy: POWERED_BY }, 400);
  const [ruling] = await currentRulings(c.env.DB, { preliminary: false, assetIds: [c.req.param("id")], asOf: date });
  if (!ruling) return c.json({ error: "No ruling was live on that date", poweredBy: POWERED_BY }, 404);
  return c.json({ poweredBy: POWERED_BY, on: date, ruling });
});

const hasAddress = (list: { chainId: number | null; address: string }[], chainId: number, address: string) =>
  list.some((n) => n.chainId === chainId && n.address.toLowerCase() === address.toLowerCase());

/** Every copy decision in force, for a client building its swap list: whether each bridged or wrapped copy counts as its original. */
api.get("/copies", async (c) => {
  const copies = [...(await servedCopies(c.env.DB))].flatMap(([originalAssetId, list]) => list.map((x) => ({ originalAssetId, ...x })));
  return c.json({ poweredBy: POWERED_BY, count: copies.length, copies });
});

/** Finds a token by CoinGecko id, CoinMarketCap id, ticker, network and contract address, or chainId and contract address. */
api.get("/lookup", async (c) => {
  const db = c.env.DB;
  const q = (k: string) => c.req.query(k)?.trim() || undefined;
  const [coingeckoId, cmcId, ticker, network, address, chainIdText] = ["coingeckoId", "cmcId", "ticker", "network", "address", "chainId"].map(q);
  let ids: string[];
  const ways = [coingeckoId, cmcId, ticker, network || address || chainIdText].filter(Boolean).length;
  if (ways > 1) return c.json({ error: "Give only one of coingeckoId, cmcId, ticker, network and address, or chainId and address", poweredBy: POWERED_BY }, 400);
  if (chainIdText) {
    const chainId = Number(chainIdText);
    if (!/^\d+$/.test(chainIdText) || !isSwapChainId(chainId))
      return c.json({ error: `chainId must be one of ${SWAP_CHAINS.map((x) => x.chainId).join(", ")}`, poweredBy: POWERED_BY }, 400);
    if (!address || network) return c.json({ error: "Give chainId with address (and no network)", poweredBy: POWERED_BY }, 400);
    // One query by address; the network names that mean this chain are matched here, not in the database.
    const own = (await db.prepare("SELECT DISTINCT asset_id AS id, network FROM network_addresses WHERE LOWER(address) = LOWER(?)")
      .bind(address).all<{ id: string; network: string }>()).results.filter((r) => chainIdFor(r.network) === chainId).map((r) => r.id);
    // An approved or refused copy's address finds its original asset; the record's `copies` says which.
    const viaCopy = [...(await servedCopies(db))].filter(([, list]) => list.some((x) => hasAddress(x.referenceAddresses, chainId, address))).map(([id]) => id);
    ids = [...new Set([...own, ...viaCopy])];
    const rulings = (await currentRulings(db, { preliminary: c.get("preliminary"), assetIds: ids }))
      .filter((r) => hasAddress(r.networks, chainId, address) || r.copies.some((x) => hasAddress(x.referenceAddresses, chainId, address)));
    return c.json({ poweredBy: POWERED_BY, count: rulings.length, rulings });
  }
  if (network || address) {
    if (!network || !address) return c.json({ error: "Give both network and address", poweredBy: POWERED_BY }, 400);
    ids = (await db.prepare("SELECT DISTINCT asset_id AS id FROM network_addresses WHERE LOWER(network) = LOWER(?) AND LOWER(address) = LOWER(?)")
      .bind(network, address).all<{ id: string }>()).results.map((r) => r.id);
  } else if (coingeckoId || cmcId || ticker) {
    const val = coingeckoId ?? cmcId ?? ticker!;
    // Written as the indexes are: LOWER for the CoinGecko id, UPPER for the ticker, and the CoinMarketCap id (digits) as it is.
    const match = coingeckoId ? "LOWER(coingecko_id) = LOWER(?)" : cmcId ? "cmc_id = ?" : "UPPER(ticker) = UPPER(?)";
    ids = (await db.prepare(`SELECT id FROM assets WHERE ${match} ORDER BY id`).bind(val).all<{ id: string }>()).results.map((r) => r.id);
  } else {
    return c.json({ error: "Give one of coingeckoId, cmcId, ticker, network and address, or chainId and address", poweredBy: POWERED_BY }, 400);
  }
  let rulings = await currentRulings(db, { preliminary: c.get("preliminary"), assetIds: ids });
  c.set("records", rulings.length);
  // By address: only tokens whose shown record carries that address (not one from a waiting or returned draft).
  if (network && address)
    rulings = rulings.filter((r) => r.networks.some((n) => n.network.toLowerCase() === network.toLowerCase() && n.address.toLowerCase() === address.toLowerCase()));
  // By name, `known` tells a token without a ruling yet from one the Screener has never registered. An address says less:
  // it may come from an unapproved draft, so it is not reported.
  const known = network || address ? {} : { known: ids.length > 0 };
  return c.json({ poweredBy: POWERED_BY, count: rulings.length, ...known, rulings });
});

/**
 * A write is stamped a moment before it is saved, so a change stamped just before a request may not be visible to
 * it yet. Bookmarks therefore stop this far in the past: a change may be sent twice, but never skipped.
 */
export const BOOKMARK_LAG_MS = 60_000;
/** `copies`: the token's list of approved copies changed (the record carries the new list). */
/** `details`: the token's name, ticker, CoinGecko id or CoinMarketCap id was corrected (the record carries the new values). */
type Change = "approved" | "withdrawn" | "copies" | "inherited" | "details";
const bookmarkNow = () => new Date(Date.now() - BOOKMARK_LAG_MS).toISOString();

/**
 * What changed since a moment: each token whose published ruling was approved or withdrawn after `since` and up to
 * `until`, with the record now in force (null when none). Keep `until` and send it as `since` next time.
 */
api.get("/changes", async (c) => {
  const db = c.env.DB;
  const since = moment(c.req.query("since") ?? "");
  if (!since) return c.json({ error: "since must be YYYY-MM-DD or a UTC timestamp like 2026-12-01T00:00:00Z", poweredBy: POWERED_BY }, 400);
  // Handing a future moment back as the next bookmark would hide every change until then.
  if (since > new Date().toISOString()) return c.json({ error: "since is in the future; send the `until` of your last sync", poweredBy: POWERED_BY }, 400);
  // Taken before the query, and never earlier than `since`, so the window only moves forward.
  const lagged = bookmarkNow();
  const until = lagged > since ? lagged : since;
  // Two queries, because the database joins at most five lists in one.
  type Row = { asset_id: string; at: string; change: Change };
  const rows = (await db.batch<Row>([
    `SELECT r.asset_id, s.at, 'approved' AS change FROM signatures s JOIN rulings r ON r.id = s.ruling_id
       WHERE s.role IN ('approved','standing') AND s.at > ?1 AND s.at <= ?2
     UNION ALL
     SELECT e.asset_id, e.at, 'withdrawn' AS change FROM events e
       WHERE e.type = 'Return' AND e.at > ?1 AND e.at <= ?2
         AND EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = e.ruling_id AND s.role IN ('approved','standing'))`,
    // Copies: the Scholar's decision, or the copy's own SCCF id filled in later. Links: the Scholar confirmed an original.
    `SELECT c.original_asset_id AS asset_id, d.at, 'copies' AS change FROM copy_decisions d JOIN copies c ON c.id = d.copy_id
       WHERE d.decision IN ('inherits','own_ruling') AND d.at > ?1 AND d.at <= ?2
     UNION ALL
     SELECT c.original_asset_id, o.at, 'copies' AS change FROM copy_own_assets o JOIN copies c ON c.id = o.copy_id
       WHERE o.at > ?1 AND o.at <= ?2
     UNION ALL
     SELECT p.copy_asset_id, w.at, 'inherited' AS change FROM wrap_link_decisions w JOIN wrap_link_proposals p ON p.id = w.proposal_id
       WHERE w.decision = 'confirmed' AND w.at > ?1 AND w.at <= ?2
     UNION ALL
     SELECT x.asset_id, x.at, 'details' AS change FROM asset_detail_changes x WHERE x.at > ?1 AND x.at <= ?2`,
  ].map((sql) => db.prepare(sql).bind(since, until)))).flatMap((r) => r.results);
  rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const latest = new Map<string, { at: string; change: Change }>();
  for (const r of rows) latest.set(r.asset_id, { at: r.at, change: r.change });
  // A linked copy follows its original, so a change to the original is also a change to its copies.
  const links = await wrapLinks(db);
  for (const [copy, link] of links) {
    const o = latest.get(link.originalAssetId);
    if (o && (o.change === "approved" || o.change === "withdrawn") && !(latest.get(copy) && latest.get(copy)!.at >= o.at))
      latest.set(copy, { at: o.at, change: "inherited" });
  }
  const records = new Map((await currentRulings(db, { preliminary: false, assetIds: [...latest.keys()] })).map((r) => [r.assetId, r]));
  const changes = [...latest].sort((a, b) => a[1].at.localeCompare(b[1].at))
    .map(([assetId, ev]) => ({ assetId, change: ev.change, changedAt: ev.at, ruling: records.get(assetId) ?? null }));
  c.set("records", changes.length);
  return c.json({ poweredBy: POWERED_BY, since, until, count: changes.length, changes });
});

async function exportData(db: D1Database) {
  // The bookmark for the first /changes call: taken before reading, and lagged, so nothing is skipped.
  const bookmark = bookmarkNow();
  const rulings = await currentRulings(db, { preliminary: false });
  return { rulings, fingerprint: await sha256(JSON.stringify(rulings)), generatedAt: new Date().toISOString(), bookmark };
}

api.get("/export.json", async (c) => {
  const { rulings, fingerprint, generatedAt, bookmark } = await exportData(c.env.DB);
  c.set("records", rulings.length);
  return c.json({ poweredBy: POWERED_BY, version: "1", generatedAt, bookmark, count: rulings.length, fingerprint, contentHash: `sha256:${fingerprint}`, rulings });
});

api.get("/export.csv", async (c) => {
  const { rulings, fingerprint, generatedAt, bookmark } = await exportData(c.env.DB);
  c.set("records", rulings.length);
  const lines = [
    "asset_id,name,ticker,status,usage_line,approved_at,last_reviewed,powered_by",
    ...rulings.map((r) => [r.assetId, r.name, r.ticker, r.status, r.usageLine, r.approvedAt, r.lastReviewed, POWERED_BY].map(csvCell).join(",")),
  ];
  return c.body(lines.join("\n") + "\n", 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "X-Powered-By": POWERED_BY, "X-SCCF-Version": "1", "X-SCCF-Date": generatedAt, "X-SCCF-Bookmark": bookmark, "X-SCCF-Fingerprint": fingerprint, "X-SCCF-Content-Hash": `sha256:${fingerprint}`,
  });
});

api.all("*", (c) => c.json({ error: "No such address; see the developer guide", poweredBy: POWERED_BY }, 404));
