import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { hashKey } from "../src/auth/keys";
import { approveMany } from "../src/review/approve";

// The free plan allows 50 database queries per request. These requests must stay well under it however much changed.
const db = env.DB;
const KEY = "sccf_query_limit_client_key_000000000000000000";
const MANY = 60;

/** Wraps a database so every query (first, all, run, raw, batch) is counted. */
function counted(inner: D1Database) {
  const box = { n: 0 };
  const QUERY = new Set(["first", "all", "run", "raw"]);
  const wrapStmt = (st: any): any => new Proxy(st, {
    get(t, k) {
      if (k === "__inner") return t;
      const v = t[k];
      if (k === "bind") return (...a: unknown[]) => wrapStmt(v.apply(t, a));
      if (QUERY.has(k as string)) return (...a: unknown[]) => { box.n++; return v.apply(t, a); };
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  const proxy = new Proxy(inner as any, {
    get(t, k) {
      if (k === "prepare") return (sql: string) => wrapStmt(t.prepare(sql));
      if (k === "batch") return (stmts: any[]) => { box.n++; return t.batch(stmts.map((s) => s.__inner ?? s)); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  }) as D1Database;
  return { db: proxy, box };
}

beforeAll(async () => {
  await db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')").run();
  await db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('ql', 'Limit', ?, 1, '2026-11-01')").bind(await hashKey(KEY)).run();
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < MANY; i++) {
    const a = `QL-${String(i).padStart(3, "0")}`;
    stmts.push(
      db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, 'SAME', 'UTIL')").bind(a, `Token ${i}`),
      db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', 'Halal', 'H1', '2026-12-01T00:00:00Z')").bind(`R-${a}`, a),
      db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', '2026-12-02T00:00:00Z')").bind(`R-${a}`),
      db.prepare("INSERT INTO network_addresses (asset_id, network, address) VALUES (?, 'Ethereum', ?)").bind(a, `0x${i}`),
      // a waiting draft for each, to approve in one go below
      db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', 'Halal', 'H1', '2026-12-05T00:00:00Z')").bind(`D-${a}`, a),
    );
  }
  await db.batch(stmts);
});

const get = async (path: string) => {
  const c = counted(db);
  const res = await app.request(path, { headers: { "X-API-Key": KEY } }, { ...env, DB: c.db });
  return { res, body: (await res.json()) as any, queries: c.box.n };
};

describe("database queries per request stay under the free plan's 50", () => {
  it(`/v1/changes with ${MANY} changed tokens`, async () => {
    const { res, body, queries } = await get("/v1/changes?since=2026-11-01");
    expect(res.status).toBe(200);
    expect(body.count).toBe(MANY);
    expect(body.changes[0].ruling).toMatchObject({ status: "Halal", networks: [{ network: "Ethereum", address: "0x0" }] });
    expect(queries).toBeLessThanOrEqual(10);
  });

  it(`/v1/lookup matching ${MANY} tokens`, async () => {
    const { body, queries } = await get("/v1/lookup?ticker=SAME");
    expect(body.count).toBe(MANY);
    expect(queries).toBeLessThanOrEqual(10);
  });

  it(`approving ${MANY} drafts at once`, async () => {
    const c = counted(db);
    const ids = Array.from({ length: MANY }, (_, i) => `D-QL-${String(i).padStart(3, "0")}`);
    expect(await approveMany(c.db, ids, "Shariah Scholar")).toHaveLength(MANY);
    expect(c.box.n).toBeLessThanOrEqual(3);
    // already approved: a second call approves nothing
    expect(await approveMany(db, ids, "Shariah Scholar")).toEqual([]);
    const sig = await db.prepare("SELECT COUNT(*) AS n FROM signatures WHERE ruling_id LIKE 'D-QL-%'").first<{ n: number }>();
    expect(sig!.n).toBe(MANY);
  });
});
