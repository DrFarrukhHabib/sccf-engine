import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { app } from "../src/index";
import { importCatalog } from "../src/catalog/load";
import { hashKey } from "../src/auth/keys";
import { backfillList } from "../src/backfill";

// Gold and silver tokens name their metal, so a swapping app never swaps gold directly for gold (18 December 2026).
const db = env.DB;
const KEY = "sccf_metal_client_key_000000000000000000000000000";
const headers = { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" };
const record = async (id: string) => ((await (await app.request(`/v1/assets/${id}`, { headers: { "X-API-Key": KEY } }, env)).json()) as any).ruling;
const ANSWERS = { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no", "GOLD-1": "no", "GOLD-2": "no", "GOLD-OUT": "no" };
const draft = (over: Record<string, unknown> = {}) => app.request("/analyst/drafts", { method: "POST", headers, body: JSON.stringify({
  assetId: "MT-1", section: "GOLD", confidence: "High", answers: ANSWERS,
  briefing: {
    project: "A regulated trust company issues tokens for gold bars it holds in a vault.",
    token: "Each token is ownership of one troy ounce in identified bars held for the holders.",
    findings: ["The bars are allocated and listed by serial number.", "The gold is not lent or leased to anyone."],
    uncertain: [], otherSide: { point: "The project could change its terms later, which would then call for another ruling.", serious: false }, reasoning: "The holder owns identified metal and nothing is lent, so the token is permissible.",
  },
  evidence: Object.fromEntries(Object.keys(ANSWERS).map((id) => [id, { evidence: `x ${id}`, sourceUrl: `https://example.org/${id}`, accessedAt: "2026-12-18" }])),
  networks: [{ network: "Ethereum", address: "0x0000000000000000000000000000000000000d01" }],
  publicFields: { what: "a token for gold held in a vault", why: "The holder owns the gold behind it.", how: "Buy and sell it on the spot." }, ...over,
}) }, env);
async function ruled(id: string, cls: string) {
  await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, ?)").bind(id, id, id, cls).run();
  await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', 'Halal', 'H2', '2026-12-01T00:00:00Z')").bind(`${id}-r`, id).run();
  await db.prepare("INSERT INTO public_fields (ruling_id, what, why, how) VALUES (?, 'a', 'b', 'c')").bind(`${id}-r`).run();
  await db.prepare("INSERT INTO network_addresses (asset_id, ruling_id, network, address) VALUES (?, ?, 'Ethereum', ?)").bind(id, `${id}-r`, `0x${id}`).run();
  await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', '2026-12-01T01:00:00Z')").bind(`${id}-r`).run();
}

beforeAll(async () => {
  await importCatalog(db, fixture as any);
  await db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('mt1', 'Metal', ?, 0, '2026-11-01')").bind(await hashKey(KEY)).run();
  await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('MT-1', 'Vault Gold', 'VGLD', 'GOLD')").run();
  await ruled("MT-OLD", "GOLD");
  await ruled("MT-W", "WRAP");
  await ruled("MT-N", "NATIVE");
});

describe("the metal of a gold or silver token", () => {
  it("is required, and must be gold or silver", async () => {
    for (const metal of [undefined, "platinum"]) {
      const res = await draft({ metal });
      expect(res.status).toBe(422);
      expect(((await res.json()) as any).error).toMatch(/metal is required/);
    }
  });

  it("is stored with the draft and served with the approved ruling; a wrapped copy carries it too", async () => {
    const res = await draft({ metal: "gold" });
    expect(res.status).toBe(201);
    const { rulingId, status } = (await res.json()) as any;
    expect(status).toBe("Halal");
    await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', '2026-12-18T00:00:00Z')").bind(rulingId).run();
    expect((await record("MT-1")).metal).toBe("gold");
    expect((await record("MT-W")).metal).toBeNull();
    await db.prepare("INSERT INTO ruling_underlying (ruling_id, underlying_asset_id, has_feature) VALUES ('MT-W-r', 'MT-1', 0)").run();
    expect(await record("MT-W")).toMatchObject({ metal: "gold", inheritsFrom: "MT-1" });
  });

  it("other tokens carry metal: null, and older gold tokens go on the backfill list", async () => {
    expect((await record("MT-N")).metal).toBeNull();
    const list = await backfillList(db, 100);
    expect(list.find((b) => b.id === "MT-OLD")?.missing).toEqual(["metal"]);
    expect(list.find((b) => b.id === "MT-1" || b.id === "MT-N")).toBeUndefined();
  });

  it("is append-only", async () => {
    await expect(db.prepare("UPDATE ruling_metal SET metal = 'silver'").run()).rejects.toThrow(/append-only/);
  });
});
