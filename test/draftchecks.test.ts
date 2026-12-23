import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { app } from "../src/index";
import { importCatalog } from "../src/catalog/load";

// Drafts are tied to the right table and malformed input gets a clear refusal (code review of 10 December 2026, items 9 and 14).
const db = env.DB;
const headers = { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" };
const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers, body: JSON.stringify(body) }, env);
const ZERO_OK = { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no" };
const BRIEF = {
  project: "The project runs a cloud storage service that people pay for with its token.",
  token: "Storage Coin is used to pay for storage on the network; holders receive nothing else.",
  findings: ["The token pays for a real storage service.", "No interest or gambling product is attached to it."],
  uncertain: [], otherSide: { point: "The project could change its terms later, which would then call for another ruling.", serious: false }, reasoning: "No check in the utility table found a concern, so the table's last line gives Halal.",
};
const draft = (over: Record<string, unknown> = {}) => {
  const answers = (over.answers as Record<string, string>) ?? { ...ZERO_OK, "UTIL-1": "no", "UTIL-2": "no", "UTIL-OUT": "no" };
  const evidence = Object.fromEntries(Object.keys(answers).map((id) => [id, { evidence: `x ${id}`, sourceUrl: `https://example.org/${id}`, accessedAt: "2026-12-01" }]));
  return post("/analyst/drafts", { assetId: "DC-1", section: "UTIL", confidence: "High", answers, evidence, briefing: BRIEF, networks: [{ network: "Ethereum", address: "0x0000000000000000000000000000000000000001" }],
    publicFields: { what: "a storage token", why: "It pays for a real service.", how: "Use it in permissible activities." }, ...over });
};
const error = async (res: Response) => ((await res.json()) as any).error as string;

beforeAll(async () => {
  await importCatalog(db, fixture as any);
  await db.batch([
    db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('DC-1', 'Storage Coin', 'STO', 'UTIL')"),
    db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('DC-2', 'Game Coin', 'GMC', 'GAME')"),
    db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('DC-2-r', 'DC-2', '1.0', 'Halal', 'H1', '2026-12-01T00:00:00Z')"),
  ]);
});

describe("the table must fit the token", () => {
  it("only a copy (ZERO-2 yes) is ruled through WRAP", async () => {
    const res = await draft({ section: "WRAP", underlyingAssetId: "DC-2", answers: { ...ZERO_OK, "WRAP-1": "no", "WRAP-3": "no", "WRAP-4": "no", "WRAP-OUT": "no" } });
    expect(res.status).toBe(422);
    expect(await error(res)).toMatch(/Only a bridged or wrapped copy/);
  });

  it("a token cannot take its own ruling as the underlying", async () => {
    const res = await draft({ underlyingAssetId: "DC-1" });
    expect(res.status).toBe(422);
    expect(await error(res)).toMatch(/another token/);
  });

  it("a table other than the token's registered class goes to the Scholar", async () => {
    const ok = await draft();
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as any).sendToScholar).toBe(false);
    const other = await draft({ assetId: "DC-2", briefing: { ...BRIEF, token: "Game Coin is used to pay for storage on the network." } });
    expect(other.status).toBe(201);
    const body = (await other.json()) as any;
    expect(body.sendToScholar).toBe(true);
    const row = await db.prepare("SELECT send_to_scholar FROM rulings WHERE id = ?").bind(body.rulingId).first<{ send_to_scholar: number }>();
    expect(row!.send_to_scholar).toBe(1);
  });
});

describe("malformed input is refused clearly, not with a server error", () => {
  it("drafts", async () => {
    for (const [over, msg] of [
      [{ confidence: "Very high" }, /confidence must be/],
      [{ confidence: undefined }, /confidence must be/],
      [{ section: undefined }, /section is required/],
      [{ answers: { ...ZERO_OK, "UTIL-1": "maybe" } }, /UTIL-1: answer yes, no or not_found/],
      [{ answers: ["yes"] }, /answers must be an object/],
    ] as const) {
      const res = await draft(over as Record<string, unknown>);
      expect(res.status, JSON.stringify(over)).toBe(422);
      expect(await error(res)).toMatch(msg);
    }
  });

  it("events and questions name a real token and ruling", async () => {
    expect(await error(await post("/analyst/events", { assetId: "NOPE", type: "Note" }))).toMatch(/Unknown asset NOPE/);
    expect(await error(await post("/analyst/events", { type: "Note" }))).toMatch(/assetId is required/);
    expect(await error(await post("/analyst/events", { assetId: "DC-1", rulingId: "DC-2-r", type: "Note" }))).toMatch(/belongs to DC-2/);
    expect((await post("/analyst/events", { assetId: "DC-2", rulingId: "DC-2-r", type: "Note" })).status).toBe(201);
    const q = { question: "Which table?", about: "A storage token.", facts: [{ text: "It pays for storage.", source: "https://example.org" }],
      noRuling: "Asked before the review.", rule: { explanation: "The rulebook asks what the token is mainly used for; that decides its result." }, places: [{ label: "Official website", url: "https://example.org", lookFor: "The section on what the token is for." }] };
    expect(await error(await post("/analyst/questions", { ...q, assetId: "NOPE" }))).toMatch(/Unknown asset NOPE/);
    expect(await error(await post("/analyst/questions", { ...q, assetId: "DC-1", rulingId: "nope" }))).toMatch(/Unknown ruling nope/);
    expect((await post("/analyst/questions", { ...q, assetId: "DC-1" })).status).toBe(201);
  });
});

describe("a wrapped token's refusal says exactly what to send", () => {
  it("names underlyingAssetId and the Scholar's example when it is missing", async () => {
    const res = await post("/analyst/drafts", { assetId: "DC-1", section: "WRAP", confidence: "High",
      answers: { "ZERO-1": "yes", "ZERO-2": "yes", "ZERO-3": "no", "ZERO-4": "no", "WRAP-1": "no", "WRAP-2": "no", "WRAP-3": "no", "WRAP-4": "no", "WRAP-OUT": "no" },
      evidence: Object.fromEntries(["ZERO-1", "ZERO-2"].map((id) => [id, { evidence: `x ${id}`, sourceUrl: `https://example.org/${id}`, accessedAt: "2026-12-01" }])), briefing: BRIEF,
      networks: [{ network: "Ethereum", address: "0x0000000000000000000000000000000000000001" }],
      publicFields: { what: "a wrapped coin", why: "It follows the original.", how: "Use it as the original." } });
    const json = (await res.json()) as any; const msg = (json.error ?? JSON.stringify(json)) as string;
    expect(msg).toContain("underlyingAssetId");
    expect(msg).toMatch(/Bitcoin's SCCF id/);
  });
});
