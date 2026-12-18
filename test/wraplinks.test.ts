import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { hashKey } from "../src/auth/keys";
import { decideLink, strictness, wrapLinks } from "../src/wraplinks";

// Token identity, PR 3: a copy with its own ruling (for example WBTC) follows its original's current ruling.
const db = env.DB;
const KEY = "sccf_wraplinks_client_key_0000000000000000000000";
const auth = { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" };
const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: auth, body: JSON.stringify(body) }, env);
const analystGet = async (path: string) => (await (await app.request(path, { headers: auth }, env)).json()) as any;
const call = (path: string) => app.request(path, { headers: { "X-API-Key": KEY } }, env);
const apiGet = async (path: string) => (await (await call(path)).json()) as any;
const BY = "scholar@example.com";

const tiles = (what: string, result: string) => [
  { title: "Is it an asset?", result: "Pass", line: "Yes." },
  { title: "What it is", result: "Pass", line: `What it is: ${what}.` },
  { title: "Core Shariah test", result, line: `Core: ${result}.` },
  { title: "Rewards and use", result: "Pass", line: "Fine." },
];

/** An approved ruling with its public card, at a given moment. */
async function ruled(asset: string, id: string, status: string, code: string, at: string, what: string, opts: { underlying?: [string, number] } = {}) {
  const label = status;
  await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', ?, ?, ?)").bind(id, asset, status, code, at).run();
  await db.prepare("INSERT INTO public_fields (ruling_id, what, why, how, know, usage_line, card_json) VALUES (?, ?, ?, ?, NULL, ?, ?)")
    .bind(id, what, `Why ${id}.`, `How ${id}.`, `Use ${id}.`, JSON.stringify({ statusLabel: label, usageLine: `Use ${id}.`, tiles: tiles(what, status === "Halal" ? "Pass" : "Fail"), activity: { hold: id } })).run();
  if (opts.underlying) await db.prepare("INSERT INTO ruling_underlying (ruling_id, underlying_asset_id, has_feature) VALUES (?, ?, ?)").bind(id, ...opts.underlying).run();
  await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', ?)").bind(id, at).run();
}
const withdraw = (asset: string, id: string, at: string) =>
  db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Return', ?, 'withdrawn')").bind(asset, id, at).run();

beforeAll(async () => {
  await db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')").run();
  await db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('wl1', 'Links', ?, 0, '2026-11-01')").bind(await hashKey(KEY)).run();
  for (const [id, name, ticker, cls] of [["WL-BTC", "Bitcoin", "BTC", "NATIVE"], ["WL-WBTC", "Wrapped Bitcoin", "WBTC", "WRAP"],
    ["WL-YBTC", "Yield Bitcoin", "YBTC", "WRAP"], ["WL-OLD", "Old Wrapped", "OWB", "WRAP"], ["WL-ETH", "Ether", "ETH", "NATIVE"]])
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, ?)").bind(id, name, ticker, cls).run();
  await ruled("WL-BTC", "BTC-a", "Halal", "H1", "2026-12-01T00:00:00Z", "the first cryptocurrency");
  await ruled("WL-WBTC", "WBTC-a", "Halal", "H1", "2026-12-02T00:00:00Z", "bitcoin wrapped on Ethereum", { underlying: ["WL-BTC", 0] });
  await ruled("WL-YBTC", "YBTC-a", "Haram", "R1", "2026-12-02T00:00:00Z", "bitcoin earning interest", { underlying: ["WL-BTC", 1] });
  await ruled("WL-OLD", "OLD-a", "Halal", "H1", "2026-11-20T00:00:00Z", "an older wrapped bitcoin");
  await ruled("WL-ETH", "ETH-a", "Halal", "H1", "2026-12-01T00:00:00Z", "the coin of Ethereum");
});

describe("strictness", () => {
  it("orders Halal, Check the company, Doubtful, Haram", () => {
    expect(["Haram: not an asset", "Halal", "Doubtful", "Check the company", "Haram"].sort((a, b) => strictness(a) - strictness(b)))
      .toEqual(["Halal", "Check the company", "Doubtful", "Haram: not an asset", "Haram"]);
  });
});

describe("serving a linked copy", () => {
  it("while statuses match, a copy without a feature shows its own record, marked as following its original", async () => {
    const r = (await apiGet("/v1/assets/WL-WBTC")).ruling;
    expect(r).toMatchObject({ assetId: "WL-WBTC", status: "Halal", usageLine: "Use WBTC-a.", inheritsFrom: "WL-BTC" });
    expect((await apiGet("/v1/assets/WL-YBTC")).ruling.inheritsFrom).toBeUndefined();
  });

  it("when the original becomes stricter, both copies follow it, keeping their own name and 'What it is'", async () => {
    await ruled("WL-BTC", "BTC-b", "Doubtful", "D1", "2026-12-10T00:00:00Z", "the first cryptocurrency");
    const w = (await apiGet("/v1/assets/WL-WBTC")).ruling;
    expect(w).toMatchObject({ name: "Wrapped Bitcoin", ticker: "WBTC", status: "Doubtful", usageLine: "Use BTC-b.", inheritsFrom: "WL-BTC",
      summary: { whatItIs: "bitcoin wrapped on Ethereum", why: "Why BTC-b." }, activity: { hold: "BTC-b" } });
    expect(w.tiles[1].line).toBe("What it is: bitcoin wrapped on Ethereum.");
    expect(w.tiles[2].line).toBe("Core: Fail."); // the original's reasoning card
    // The copy with a feature keeps its own stricter ruling.
    expect((await apiGet("/v1/assets/WL-YBTC")).ruling).toMatchObject({ status: "Haram", usageLine: "Use YBTC-a." });
  });

  it("a copy without a feature also follows its original to a less strict ruling; a copy with one does not", async () => {
    await ruled("WL-YBTC", "YBTC-b", "Doubtful", "D1", "2026-12-11T00:00:00Z", "bitcoin earning interest", { underlying: ["WL-BTC", 1] });
    await ruled("WL-BTC", "BTC-c", "Halal", "H1", "2026-12-12T00:00:00Z", "the first cryptocurrency");
    expect((await apiGet("/v1/assets/WL-WBTC")).ruling.status).toBe("Halal");
    expect((await apiGet("/v1/assets/WL-YBTC")).ruling.status).toBe("Doubtful");
  });

  it("the list, export and lookups agree with the single record", async () => {
    const list = (await apiGet("/v1/rulings")).rulings.filter((r: any) => r.assetId.startsWith("WL-")).map((r: any) => `${r.assetId}:${r.status}`);
    expect(list).toEqual(["WL-BTC:Halal", "WL-ETH:Halal", "WL-OLD:Halal", "WL-WBTC:Halal", "WL-YBTC:Doubtful"]);
    expect((await apiGet("/v1/lookup?ticker=WBTC")).rulings[0].inheritsFrom).toBe("WL-BTC");
  });

  it("an earlier date shows the copy as it followed its original then", async () => {
    expect((await apiGet("/v1/assets/WL-WBTC/on/2026-12-10")).ruling.status).toBe("Doubtful");
  });

  it("reports the copies as 'inherited' when their original changes", async () => {
    const res = await apiGet("/v1/changes?since=2026-12-11T12:00:00Z");
    const byAsset = Object.fromEntries(res.changes.map((c: any) => [c.assetId, c.change]));
    expect(byAsset).toMatchObject({ "WL-BTC": "approved", "WL-WBTC": "inherited", "WL-YBTC": "inherited" });
  });

  it("when the original is withdrawn with nothing before it, a copy without a feature is not rated", async () => {
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('WL-SOLO', 'Solo', 'SOLO', 'NATIVE'), ('WL-WSOLO', 'Wrapped Solo', 'WSOLO', 'WRAP')").run();
    await ruled("WL-SOLO", "SOLO-a", "Halal", "H1", "2026-12-01T00:00:00Z", "a coin");
    await ruled("WL-WSOLO", "WSOLO-a", "Halal", "H1", "2026-12-02T00:00:00Z", "a wrapped coin", { underlying: ["WL-SOLO", 0] });
    await withdraw("WL-SOLO", "SOLO-a", "2026-12-05T00:00:00Z");
    expect((await call("/v1/assets/WL-WSOLO")).status).toBe(404);
    const res = await apiGet("/v1/changes?since=2026-12-04");
    expect(res.changes.find((c: any) => c.assetId === "WL-WSOLO")).toMatchObject({ change: "inherited", ruling: null });
  });
});

describe("links for older wrapped tokens", () => {
  it("lists an unlinked wrapped token for the AI Analyst, takes a proposal, and links it once confirmed", async () => {
    expect((await analystGet("/analyst/queue")).wrapLinks.unlinked.map((u: any) => u.assetId)).toContain("WL-OLD");
    expect((await post("/analyst/wrap-links", { copyAssetId: "WL-OLD", originalAssetId: "WL-BTC", hasFeature: false })).status).toBe(422); // no note
    expect((await post("/analyst/wrap-links", { copyAssetId: "WL-BTC", originalAssetId: "WL-ETH", hasFeature: false, note: "x" })).status).toBe(422); // not WRAP
    expect((await post("/analyst/wrap-links", { copyAssetId: "WL-WBTC", originalAssetId: "WL-BTC", hasFeature: false, note: "x" })).status).toBe(409); // linked
    const res = await post("/analyst/wrap-links", { copyAssetId: "WL-OLD", originalAssetId: "WL-BTC", hasFeature: false, note: "Its docs say it is backed by bitcoin." });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as any;
    expect((await post("/analyst/wrap-links", { copyAssetId: "WL-OLD", originalAssetId: "WL-BTC", hasFeature: false, note: "again" })).status).toBe(409);
    expect((await analystGet("/analyst/queue")).wrapLinks.unlinked.map((u: any) => u.assetId)).not.toContain("WL-OLD");
    expect((await apiGet("/v1/assets/WL-OLD")).ruling.inheritsFrom).toBeUndefined();
    await expect(decideLink(db, id, "rejected", { by: BY })).rejects.toThrow(/Say what/);
    await decideLink(db, id, "confirmed", { by: BY });
    expect((await wrapLinks(db)).get("WL-OLD")).toEqual({ originalAssetId: "WL-BTC", hasFeature: false });
    expect((await apiGet("/v1/assets/WL-OLD")).ruling.inheritsFrom).toBe("WL-BTC");
  });

  it("reports a confirmed link in /v1/changes, so a client's copy of the status never goes stale", async () => {
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('WL-D', 'Doubtful coin', 'DC', 'NATIVE'), ('WL-WD', 'Wrapped DC', 'WDC', 'WRAP')").run();
    await ruled("WL-D", "D-a", "Doubtful", "D1", "2026-11-20T00:00:00Z", "a coin");
    await ruled("WL-WD", "WD-a", "Halal", "H1", "2026-11-20T00:00:00Z", "a wrapped coin");
    const { id } = (await (await post("/analyst/wrap-links", { copyAssetId: "WL-WD", originalAssetId: "WL-D", hasFeature: false, note: "Backed by DC." })).json()) as any;
    const of = async (since: string) => (await apiGet(`/v1/changes?since=${since}`)).changes.find((c: any) => c.assetId === "WL-WD");
    expect(await of("2026-12-13")).toBeUndefined();
    await decideLink(db, id, "confirmed", { by: BY }, "2026-12-14T00:00:00.000Z");
    expect(await of("2026-12-13")).toMatchObject({ change: "inherited", ruling: { status: "Doubtful", inheritsFrom: "WL-D" } });
    expect(await of("2026-12-15")).toBeUndefined();
  });

  it("a rejected proposal puts the token back on the list with the Scholar's note", async () => {
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('WL-OLD2', 'Old Two', 'OW2', 'WRAP')").run();
    await ruled("WL-OLD2", "OLD2-a", "Halal", "H1", "2026-11-20T00:00:00Z", "another wrapped coin");
    const { id } = (await (await post("/analyst/wrap-links", { copyAssetId: "WL-OLD2", originalAssetId: "WL-ETH", hasFeature: false, note: "Backed by ether." })).json()) as any;
    await decideLink(db, id, "rejected", { note: "It is backed by bitcoin, not ether", by: BY });
    const entry = (await analystGet("/analyst/queue")).wrapLinks.unlinked.find((u: any) => u.assetId === "WL-OLD2");
    expect(entry.rejectedNote).toBe("It is backed by bitcoin, not ether");
  });

  it("puts a linked copy on the re-review list when its original changed after the copy's approval", async () => {
    const follow = async () => (await analystGet("/analyst/queue")).wrapLinks.followOriginal.map((f: any) => f.assetId);
    // Bitcoin was re-ruled on 12 Dec; WBTC was last approved on 2 Dec and Yield Bitcoin on 11 Dec.
    expect(await follow()).toEqual(expect.arrayContaining(["WL-WBTC", "WL-YBTC"]));
    expect(await follow()).not.toContain("WL-ETH");
    // A copy whose re-review draft is already waiting is not offered again.
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('WBTC-draft', 'WL-WBTC', '1.0', 'Halal', 'H1', '2026-12-13T00:00:00Z')").run();
    expect(await follow()).not.toContain("WL-WBTC");
  });
});

describe("records are append-only", () => {
  it("refuses to change or delete links", async () => {
    for (const sql of ["UPDATE ruling_underlying SET has_feature = 1", "DELETE FROM wrap_link_proposals", "UPDATE wrap_link_decisions SET decision = 'rejected'"])
      await expect(db.prepare(sql).run()).rejects.toThrow(/append-only/);
  });
});
