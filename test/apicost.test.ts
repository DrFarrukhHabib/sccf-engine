import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { hashKey } from "../src/auth/keys";
import { DAILY_LIMIT } from "../src/routes/api";

/**
 * The free plan's 5 million database rows a day are shared by every client, the protocol and the desk (code review of
 * 25 December 2026). A request about one token must read that token's rows, not every token's.
 */
const db = env.DB;
const KEY = "sccf_api_cost_client_key_00000000000000000000000";
const TOKENS = 200;

/** Adds up the rows every query of a request reads. */
function metered(inner: D1Database) {
  const box = { rows: 0 };
  const stmt = (s: any): any => new Proxy(s, { get(t, k) {
    if (k === "__inner") return t;
    if (k === "bind") return (...a: unknown[]) => stmt(t.bind(...a));
    if (k === "all" || k === "run") return async () => { const r = await t[k](); box.rows += r.meta.rows_read; return r; };
    if (k === "first") return async () => { const r = await t.all(); box.rows += r.meta.rows_read; return r.results[0] ?? null; };
    const v = t[k]; return typeof v === "function" ? v.bind(t) : v;
  } });
  const proxy = new Proxy(inner as any, { get(t, k) {
    if (k === "prepare") return (q: string) => stmt(t.prepare(q));
    if (k === "batch") return async (l: any[]) => { const rs = await t.batch(l.map((x) => x.__inner ?? x)); for (const r of rs) box.rows += r.meta.rows_read; return rs; };
    const v = t[k]; return typeof v === "function" ? v.bind(t) : v;
  } });
  return { db: proxy as D1Database, box };
}
const get = (path: string, d1: D1Database = db) => app.request(path, { headers: { "X-API-Key": KEY } }, { ...env, DB: d1 });
const used = async () => (await db.prepare("SELECT requests FROM api_usage WHERE client_id = 'cost'").first<{ requests: number }>())?.requests ?? 0;
const setUsed = (n: number) => db.prepare("INSERT OR REPLACE INTO api_usage (client_id, day, requests) VALUES ('cost', date('now'), ?)").bind(n).run();

beforeAll(async () => {
  await db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')").run();
  await db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('cost', 'Cost', ?, 0, '2026-11-01')").bind(await hashKey(KEY)).run();
  const st: D1PreparedStatement[] = [];
  for (let i = 1; i <= TOKENS; i++) {
    const a = `C-${i}`, at = `2026-11-${String((i % 28) + 1).padStart(2, "0")}T09:00:00.000Z`;
    st.push(
      db.prepare("INSERT INTO assets (id, name, ticker, class, coingecko_id, cmc_id) VALUES (?, ?, ?, 'UTIL', ?, ?)").bind(a, `Token ${i}`, `T${i}`, `token-${i}`, String(i)),
      db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', 'Halal', 'H1', ?)").bind(`R-${i}`, a, at),
      db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', ?)").bind(`R-${i}`, at),
      db.prepare("INSERT INTO events (asset_id, ruling_id, type, at) VALUES (?, ?, 'Approval', ?)").bind(a, `R-${i}`, at),
      db.prepare("INSERT INTO network_addresses (asset_id, ruling_id, network, address) VALUES (?, ?, 'Ethereum', ?)").bind(a, `R-${i}`, `0x${i.toString(16).padStart(40, "0")}`),
    );
  }
  await db.batch(st);
});

describe("what a client's request costs", () => {
  it(`a request about one token reads few rows, with ${TOKENS} tokens in the database`, async () => {
    const address = `0x${(7).toString(16).padStart(40, "0")}`;
    for (const path of ["/v1/assets/C-7", "/v1/lookup?ticker=t7", "/v1/lookup?coingeckoId=token-7", "/v1/lookup?cmcId=7",
      `/v1/lookup?chainId=1&address=${address}`, `/v1/lookup?network=Ethereum&address=${address}`]) {
      const m = metered(db);
      const res = await get(path, m.db);
      const body = (await res.json()) as any;
      expect((body.ruling ?? body.rulings[0]).assetId, path).toBe("C-7");
      expect(m.box.rows, path).toBeLessThan(100);
    }
  });

  it("a sync with nothing new reads almost nothing", async () => {
    const m = metered(db);
    expect(((await (await get("/v1/changes?since=2026-12-01", m.db)).json()) as any).count).toBe(0);
    expect(m.box.rows).toBeLessThan(50);
  });

  it("a response counts as one request, plus one for every 50 records", async () => {
    await setUsed(0);
    await get("/v1/assets/C-7");
    expect(await used()).toBe(1);
    await get("/v1/export.json");
    expect(await used()).toBe(1 + 1 + TOKENS / 50);
  });

  it("requests sent at the same moment cannot pass the daily limit together", async () => {
    await setUsed(DAILY_LIMIT - 3);
    const statuses = (await Promise.all(Array.from({ length: 20 }, () => get("/v1/copies")))).map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(3);
    expect(statuses.filter((s) => s === 429)).toHaveLength(17);
    expect(await used()).toBe(DAILY_LIMIT);
  });
});
