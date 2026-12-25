import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { hashKey } from "../src/auth/keys";

// Answers a client's developer meets while connecting (code review of 25 December 2026): errors, filters, lookups, dates.
const db = env.DB;
const KEY = "sccf_answers_client_key_000000000000000000000000", PRELIM = "sccf_answers_prelim_key_000000000000000000000000";
const get = (path: string, key = KEY, e: any = env) => app.request(path, { headers: { "X-API-Key": key } }, e);
const body = async (path: string, key = KEY) => (await (await get(path, key)).json()) as any;

const ruling = (id: string, asset: string, status: string, code: string, at: string, opts: { signed?: string; supersedes?: string; returned?: string; label?: string } = {}) => db.batch([
  db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, supersedes, created_at) VALUES (?, ?, '1.0', ?, ?, ?, ?)").bind(id, asset, status, code, opts.supersedes ?? null, at),
  db.prepare("INSERT INTO public_fields (ruling_id, what, why, how, card_json) VALUES (?, 'x', 'x', 'x', ?)").bind(id, JSON.stringify({ statusLabel: opts.label ?? status })),
  ...(opts.signed ? [db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'S', ?)").bind(id, opts.signed)] : []),
  ...(opts.returned ? [db.prepare("INSERT INTO events (asset_id, ruling_id, type, at) VALUES (?, ?, 'Return', ?)").bind(asset, id, opts.returned)] : []),
]);

beforeAll(async () => {
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')"),
    db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('an1', 'A', ?, 0, 'x'), ('an2', 'P', ?, 1, 'x')").bind(await hashKey(KEY), await hashKey(PRELIM)),
    db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('N-1', 'Hype', 'HYP', 'MEME'), ('N-2', 'Lender', 'LND', 'EXCH'), ('N-3', 'Unrated', 'UNR', 'UTIL'), ('N-4', 'Restored', 'RST', 'UTIL'), ('N-5', 'Redrafted', 'RDR', 'UTIL')"),
  ]);
  await ruling("n1", "N-1", "Haram", "R7", "2026-12-01T00:00:00Z", { signed: "2026-12-01T01:00:00.000Z", label: "Haram: not an asset" });
  await ruling("n2", "N-2", "Haram", "R1", "2026-12-01T00:00:00Z", { signed: "2026-12-01T01:00:00.000Z" });
  await ruling("n4a", "N-4", "Halal", "H1", "2026-12-01T00:00:00Z", { signed: "2026-12-01T01:00:00.000Z" });
  await ruling("n4b", "N-4", "Doubtful", "D2", "2026-12-05T00:00:00Z", { signed: "2026-12-05T01:00:00.000Z", supersedes: "n4a", returned: "2026-12-09T08:00:00.000Z" });
  await ruling("n5a", "N-5", "Halal", "H1", "2026-12-01T00:00:00Z");
  await ruling("n5b", "N-5", "Haram", "R1", "2026-12-02T00:00:00Z", { supersedes: "n5a", returned: "2026-12-03T00:00:00Z" });
});

describe("answers to a client", () => {
  it("every error is JSON, also for an unknown address and when the database does not answer", async () => {
    const lost = await get("/v1/nothing");
    expect(lost.status).toBe(404);
    expect(await lost.json()).toMatchObject({ poweredBy: "Najm Screener", error: expect.stringMatching(/No such address/) });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = await get("/v1/rulings", KEY, { ...env, DB: { prepare() { throw new Error("D1_ERROR: secret detail"); } } });
    quiet.mockRestore();
    expect(down.status).toBe(503);
    expect(down.headers.get("Retry-After")).toBe("300");
    const text = await down.text();
    expect(JSON.parse(text)).toMatchObject({ poweredBy: "Najm Screener" });
    expect(text).not.toContain("D1_ERROR");
  });

  it("no answer may be kept by a cache on the way", async () => {
    for (const p of ["/v1/rulings", "/v1/export.csv", "/v1/assets/N-3"]) expect((await get(p)).headers.get("Cache-Control"), p).toBe("no-store");
    expect((await get("/v1/rulings", "wrong")).headers.get("Cache-Control")).toBe("no-store");
  });

  it("filters by every status the guide names, and by class in any letter case", async () => {
    const ids = async (q: string) => (await body(`/v1/rulings?${q}`)).rulings.map((r: any) => r.assetId);
    expect(await ids("status=Haram")).toEqual(["N-1", "N-2"]);
    expect(await ids("status=Haram:%20not%20an%20asset")).toEqual(["N-1"]);
    expect(await ids("class=exch")).toEqual(["N-2"]);
  });

  it("a lookup takes one way to name a token, and tells \"not yet rated\" from \"unknown\"", async () => {
    expect((await get("/v1/lookup?ticker=HYP&coingeckoId=hype")).status).toBe(400);
    expect((await get("/v1/lookup?ticker=HYP&chainId=1&address=0x1")).status).toBe(400);
    expect(await body("/v1/lookup?ticker=UNR")).toMatchObject({ count: 0, known: true });
    expect(await body("/v1/lookup?ticker=NOPE")).toMatchObject({ count: 0, known: false });
    expect(await body("/v1/lookup?network=Ethereum&address=0x1")).not.toHaveProperty("known");
    expect(await body("/v1/assets/N-3")).toMatchObject({ known: true });
    expect(await body("/v1/assets/N-99")).toMatchObject({ known: false });
  });

  it("after a withdrawal, updatedAt is the moment the earlier ruling came back into force", async () => {
    expect((await body("/v1/assets/N-4")).ruling).toMatchObject({ rulingId: "n4a", status: "Halal", updatedAt: "2026-12-09T08:00:00.000Z" });
    expect((await body("/v1/assets/N-4/on/2026-12-03")).ruling.updatedAt).toBe("2026-12-01T01:00:00.000Z");
  });

  it("a preliminary client never sees a draft that was already replaced", async () => {
    expect((await get("/v1/assets/N-5", PRELIM)).status).toBe(404);
  });

  it("over the daily limit, the answer says when to come back", async () => {
    await db.prepare("INSERT OR REPLACE INTO api_usage (client_id, day, requests) VALUES ('an1', date('now'), 1000)").run();
    const res = await get("/v1/copies");
    expect(res.status).toBe(429);
    const wait = Number(res.headers.get("Retry-After"));
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(86_400);
  });
});
