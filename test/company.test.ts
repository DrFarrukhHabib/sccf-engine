import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { app } from "../src/index";
import { importCatalog } from "../src/catalog/load";
import { hashKey } from "../src/auth/keys";
import { backfillList } from "../src/backfill";

// Token identity, PR 4: a "Check the company" ruling names the company, and exports carry a content hash.
const db = env.DB;
const KEY = "sccf_company_client_key_0000000000000000000000000";
const headers = { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" };
const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers, body: JSON.stringify(body) }, env);
const call = (path: string) => app.request(path, { headers: { "X-API-Key": KEY } }, env);
const ZERO_OK = { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no" };
const BRIEF = {
  project: "A regulated issuer offers tokens that each represent one share it holds for the holder.",
  token: "Each EXMx token is a claim to one share held in custody for the holder; it pays the dividends through.",
  findings: ["The custodian holds the shares in the holder's name.", "The company itself is a technology business."],
  uncertain: [], otherSide: { point: "The project could change its terms later, which would then call for another ruling.", serious: false }, reasoning: "No check in the tokenized share table found a concern, so the result is Check the company.",
};
const ANSWERS = { ...ZERO_OK, "STOCK-1": "no", "STOCK-2": "no", "STOCK-3": "no", "STOCK-4A": "no", "STOCK-OUT": "no" };
const draft = (over: Record<string, unknown> = {}) => post("/analyst/drafts", {
  assetId: "CO-1", section: "STOCK", confidence: "High", answers: ANSWERS, briefing: BRIEF,
  evidence: Object.fromEntries(Object.keys(ANSWERS).map((id) => [id, { evidence: `x ${id}`, sourceUrl: `https://example.org/${id}`, accessedAt: "2026-12-17" }])),
  networks: [{ network: "Ethereum", address: "0x0000000000000000000000000000000000000c01" }],
  publicFields: { what: "a token for one share of a listed company", why: "The token structure is sound; the company itself is not screened here.", how: "Check the company on a Shariah stock-screening service first." },
  ...over,
});

beforeAll(async () => {
  await importCatalog(db, fixture as any);
  await db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('co1', 'Company', ?, 0, '2026-11-01')").bind(await hashKey(KEY)).run();
  await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('CO-1', 'Tokenized Example', 'EXMx', 'STOCK'), ('CO-OLD', 'Old Share', 'OLDx', 'STOCK')").run();
  // An older "Check the company" ruling, from before the company was stored.
  await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('CO-OLD-r', 'CO-OLD', '1.0', 'Check the company', 'S1', '2026-12-01T00:00:00Z')").run();
  await db.prepare("INSERT INTO public_fields (ruling_id, what, why, how) VALUES ('CO-OLD-r', 'a share token', 'Sound structure.', 'Check the company.')").run();
  await db.prepare("INSERT INTO network_addresses (asset_id, ruling_id, network, address) VALUES ('CO-OLD', 'CO-OLD-r', 'Ethereum', '0x0000000000000000000000000000000000000c02')").run();
  await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES ('CO-OLD-r', 'approved', 'Shariah Scholar', '2026-12-01T01:00:00Z')").run();
});

describe("company details for Check the company", () => {
  it("refuses a Check the company draft without the company, or with part of it", async () => {
    expect((await draft()).status).toBe(422);
    const res = await draft({ company: { name: "Example Corp", stockTicker: "EXM" } });
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).error).toMatch(/company is required/);
  });

  it("stores the company with the draft and serves it with the approved ruling", async () => {
    const res = await draft({ company: { name: " Example Corp ", stockTicker: "EXM", exchange: "Nasdaq" } });
    expect(res.status).toBe(201);
    const { rulingId, status } = (await res.json()) as any;
    expect(status).toBe("Check the company");
    await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', '2026-12-10T00:00:00Z')").bind(rulingId).run();
    const r = ((await (await call("/v1/assets/CO-1")).json()) as any).ruling;
    expect(r.company).toEqual({ name: "Example Corp", stockTicker: "EXM", exchange: "Nasdaq" });
  });

  it("other rulings carry company: null", async () => {
    expect(((await (await call("/v1/assets/CO-OLD")).json()) as any).ruling.company).toBeNull();
  });

  it("an older Check the company ruling without its company goes on the backfill list", async () => {
    const list = await backfillList(db, 100);
    expect(list.find((b) => b.id === "CO-OLD")?.missing).toEqual(["company"]);
    expect(list.find((b) => b.id === "CO-1")).toBeUndefined();
  });

  it("company details are append-only", async () => {
    await expect(db.prepare("UPDATE ruling_company SET name = 'x'").run()).rejects.toThrow(/append-only/);
  });
});

describe("content hash", () => {
  it("export.json carries contentHash, the same SHA-256 as fingerprint; the CSV carries it as a header", async () => {
    const body = (await (await call("/v1/export.json")).json()) as any;
    expect(body.contentHash).toBe(`sha256:${body.fingerprint}`);
    expect(body.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const csv = await call("/v1/export.csv");
    expect(csv.headers.get("X-SCCF-Content-Hash")).toBe(`sha256:${csv.headers.get("X-SCCF-Fingerprint")}`);
  });
});
