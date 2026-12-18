import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { hashKey } from "../src/auth/keys";
import { correctDetails, detailHistory } from "../src/details";

// Correcting a token's identifying details, with a note; clients are told (18 December 2026, TEL after its contract migration).
const db = env.DB;
const KEY = "sccf_details_client_key_0000000000000000000000000";
const apiGet = async (path: string) => (await (await app.request(path, { headers: { "X-API-Key": KEY } }, env)).json()) as any;
const BY = "scholar@example.com";

beforeAll(async () => {
  await db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')").run();
  await db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('dt1', 'Details', ?, 0, '2026-11-01')").bind(await hashKey(KEY)).run();
  await db.prepare("INSERT INTO assets (id, name, ticker, class, coingecko_id, cmc_id) VALUES ('DT-TEL', 'Telcoin', 'TEL', 'NATIVE', 'telcoin', '2394'), ('DT-X', 'Other', 'OTH', 'UTIL', 'other-coin', '1')").run();
  await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('DT-TEL-r', 'DT-TEL', '1.0', 'Halal', 'H1', '2026-12-08T00:00:00Z')").run();
  await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES ('DT-TEL-r', 'approved', 'Shariah Scholar', '2026-12-08T01:00:00Z')").run();
});

describe("correcting token details", () => {
  it("needs a note, a change, and valid ids", async () => {
    await expect(correctDetails(db, "DT-TEL", { coingeckoId: "telcoin-2" }, BY)).rejects.toThrow(/Give a note/);
    await expect(correctDetails(db, "DT-TEL", { coingeckoId: "telcoin", note: "x" }, BY)).rejects.toThrow(/Nothing changed/);
    await expect(correctDetails(db, "DT-TEL", { coingeckoId: "Telcoin 2", note: "x" }, BY)).rejects.toThrow(/lowercase/);
    await expect(correctDetails(db, "DT-TEL", { cmcId: "abc", note: "x" }, BY)).rejects.toThrow(/number/);
    await expect(correctDetails(db, "DT-TEL", { ticker: "T EL", note: "x" }, BY)).rejects.toThrow(/without spaces/);
    await expect(correctDetails(db, "DT-NONE", { name: "x", note: "x" }, BY)).rejects.toThrow(/No token/);
  });

  it("refuses an id that already belongs to another token", async () => {
    await expect(correctDetails(db, "DT-TEL", { coingeckoId: "other-coin", note: "x" }, BY)).rejects.toThrow(/already belongs to Other \(DT-X\)/);
  });

  it("changes only what differs, keeps each change with its note, and tells clients", async () => {
    const n = await correctDetails(db, "DT-TEL", { name: "Telcoin", ticker: "TEL", coingeckoId: "telcoin-2", cmcId: "2394",
      note: "CoinGecko moved the migrated 18-decimal TEL to telcoin-2; telcoin-old is the legacy contract" }, BY, "2026-12-18T00:00:00Z");
    expect(n).toBe(1);
    expect(await detailHistory(db, "DT-TEL")).toEqual([{ field: "coingecko_id", old_value: "telcoin", new_value: "telcoin-2",
      note: "CoinGecko moved the migrated 18-decimal TEL to telcoin-2; telcoin-old is the legacy contract", at: "2026-12-18T00:00:00Z" }]);
    expect((await apiGet("/v1/assets/DT-TEL")).ruling.coingeckoId).toBe("telcoin-2");
    expect((await apiGet("/v1/lookup?coingeckoId=telcoin-2")).rulings.map((r: any) => r.assetId)).toEqual(["DT-TEL"]);
    const change = (await apiGet("/v1/changes?since=2026-12-17")).changes.find((c: any) => c.assetId === "DT-TEL");
    expect(change).toMatchObject({ change: "details", ruling: { coingeckoId: "telcoin-2" } });
  });

  it("an empty id clears it", async () => {
    await correctDetails(db, "DT-X", { cmcId: "", note: "No CoinMarketCap listing" }, BY);
    expect((await db.prepare("SELECT cmc_id FROM assets WHERE id = 'DT-X'").first<{ cmc_id: string | null }>())?.cmc_id).toBeNull();
  });

  it("the record of changes is append-only", async () => {
    await expect(db.prepare("UPDATE asset_detail_changes SET note = 'x'").run()).rejects.toThrow(/append-only/);
  });
});
