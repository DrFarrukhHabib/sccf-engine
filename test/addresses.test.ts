import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { hashKey } from "../src/auth/keys";
import { backfillList } from "../src/backfill";

// Contract addresses reach clients only with the ruling that gave them, once the Scholar approved it (review item 2).
const db = env.DB;
const KEY = "sccf_address_client_key_00000000000000000000000";
const PRELIM = "sccf_address_prelim_key_00000000000000000000000";
const get = async (path: string, key = KEY) => (await (await app.request(path, { headers: { "X-API-Key": key } }, env)).json()) as any;
const nets = (body: any) => body.ruling?.networks.map((n: any) => `${n.network}:${n.address}`);

async function ruling(id: string, asset: string, created: string, opts: { signed?: string; returned?: boolean; addresses?: string[] } = {}) {
  await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', 'Halal', 'H1', ?)").bind(id, asset, created).run();
  if (opts.signed) await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', ?)").bind(id, opts.signed).run();
  if (opts.returned) await db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Return', ?, 'fix')").bind(asset, id, created).run();
  for (const a of opts.addresses ?? [])
    await db.prepare("INSERT INTO network_addresses (asset_id, ruling_id, network, address, source, checked_at) VALUES (?, ?, 'Ethereum', ?, 'analyst', ?)").bind(asset, id, a, created).run();
}

beforeAll(async () => {
  await db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')").run();
  await db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('ad1', 'Full', ?, 0, '2026-11-01')").bind(await hashKey(KEY)).run();
  await db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('ad2', 'Prelim', ?, 1, '2026-11-01')").bind(await hashKey(PRELIM)).run();
  for (const id of ["N-1", "N-2", "N-3", "N-4"])
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'UTIL')").bind(id, id, id).run();
  // N-1: approved with 0xGOOD; a returned draft gave 0xFAKE; a waiting draft gives 0xNEW.
  await ruling("N1-a", "N-1", "2026-12-01T00:00:00Z", { signed: "2026-12-01T01:00:00Z", addresses: ["0xGOOD"] });
  await ruling("N1-b", "N-1", "2026-12-02T00:00:00Z", { returned: true, addresses: ["0xFAKE"] });
  await ruling("N1-c", "N-1", "2026-12-03T00:00:00Z", { addresses: ["0xNEW"] });
  // N-2: an older approved ruling with 0xOLD; the newest approved ruling dropped it and gives 0xKEEP.
  await ruling("N2-a", "N-2", "2026-12-01T00:00:00Z", { signed: "2026-12-01T01:00:00Z", addresses: ["0xOLD"] });
  await ruling("N2-b", "N-2", "2026-12-02T00:00:00Z", { signed: "2026-12-02T01:00:00Z", addresses: ["0xKEEP"] });
  // N-3: an approved ruling from before the standard record gave none; an earlier approved one and an older address list exist.
  await ruling("N3-a", "N-3", "2026-11-20T00:00:00Z", { signed: "2026-11-20T01:00:00Z", addresses: ["0xEARLIER"] });
  await ruling("N3-b", "N-3", "2026-12-01T00:00:00Z", { signed: "2026-12-01T01:00:00Z" });
  await db.prepare("INSERT INTO network_addresses (asset_id, network, address) VALUES ('N-3', 'Solana', 'LEGACY')").run();
  // N-4: approved with no addresses; only a returned draft gave one.
  await ruling("N4-a", "N-4", "2026-12-01T00:00:00Z", { signed: "2026-12-01T01:00:00Z" });
  await ruling("N4-b", "N-4", "2026-12-02T00:00:00Z", { returned: true, addresses: ["0xRETURNED"] });
});

describe("contract addresses", () => {
  it("an approved record shows only the addresses approved with it, marked unverified", async () => {
    const body = await get("/v1/assets/N-1");
    expect(nets(body)).toEqual(["Ethereum:0xGOOD"]);
    expect(body.ruling.networks[0].verified).toBe(false);
    expect(nets(await get("/v1/assets/N-2"))).toEqual(["Ethereum:0xKEEP"]);
  });

  it("a waiting draft's addresses show only with that draft, for a preliminary client", async () => {
    expect(nets(await get("/v1/assets/N-1", PRELIM))).toEqual(["Ethereum:0xNEW"]);
  });

  it("an older ruling with no addresses of its own shows those from the token's approved rulings, never a returned draft's", async () => {
    expect(nets(await get("/v1/assets/N-3")).sort()).toEqual(["Ethereum:0xEARLIER", "Solana:LEGACY"]);
    expect(nets(await get("/v1/assets/N-4"))).toEqual([]);
  });

  it("lookup by address finds only addresses clients are shown", async () => {
    const ids = async (a: string) => (await get(`/v1/lookup?network=Ethereum&address=${a}`)).rulings.map((r: any) => r.assetId);
    expect(await ids("0xgood")).toEqual(["N-1"]);
    expect(await ids("0xFAKE")).toEqual([]);
    expect(await ids("0xRETURNED")).toEqual([]);
    expect(await ids("0xOLD")).toEqual([]);
  });

  it("the backfill counts a token as missing addresses when only a returned draft gave them", async () => {
    const list = await backfillList(db, 100);
    expect(list.find((b) => b.id === "N-4")?.missing).toContain("networks");
    expect(list.find((b) => b.id === "N-3")?.missing ?? []).not.toContain("networks");
    expect(list.find((b) => b.id === "N-2")?.missing ?? []).not.toContain("networks");
  });
});
