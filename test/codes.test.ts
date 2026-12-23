import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { app } from "../src/index";
import { importCatalog } from "../src/catalog/load";
import { codeFitsStatus } from "../src/rules/derive";

// A code supplied by the AI Analyst must belong to the derived status (code review of 10 December 2026, item 4).
const db = env.DB;
const ZERO_OK = { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no" };
const BRIEF = {
  project: "The project offers a basket token that holds several large digital assets in fixed proportions.",
  token: "The token represents a share of the basket; its value follows the assets held in the basket.",
  findings: ["Every component of the basket is a chain coin.", "The basket holds the components themselves."],
  uncertain: [], otherSide: { point: "The project could change its terms later, which would then call for another ruling.", serious: false }, reasoning: "No component is Haram or Doubtful, so the table's last line gives Halal with the components' code.",
};
const indexDraft = (codes: unknown) => {
  const answers = { ...ZERO_OK, "INDEX-1": "no", "INDEX-2": "no", "INDEX-3": "no", "INDEX-OUT": "no" };
  const evidence = Object.fromEntries(Object.keys(answers).map((id) => [id, { evidence: `x ${id}`, sourceUrl: `https://example.org/${id}`, accessedAt: "2026-12-01" }]));
  return app.request("/analyst/drafts", {
    method: "POST", headers: { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" },
    body: JSON.stringify({ assetId: "CD-1", section: "INDEX", confidence: "High", answers, evidence, codes, briefing: BRIEF, networks: [{ network: "Ethereum", address: "0x0000000000000000000000000000000000000001" }],
      publicFields: { what: "a basket token", why: "Its components are all compliant.", how: "Use it in permissible activities." } }),
  }, env);
};

beforeAll(async () => {
  await importCatalog(db, fixture as any);
  await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('CD-1', 'Basket', 'BSK', 'INDEX')").run();
});

describe("codes match statuses", () => {
  it("each status takes only its own codes", () => {
    expect(codeFitsStatus("Halal", "H2")).toBe(true);
    expect(codeFitsStatus("Halal", "R7")).toBe(false);
    expect(codeFitsStatus("Doubtful", "D5")).toBe(true);
    expect(codeFitsStatus("Haram", "D1")).toBe(false);
    expect(codeFitsStatus("Haram", "R6")).toBe(false);
    expect(codeFitsStatus("Check the company", "S1")).toBe(true);
  });

  it("refuses a draft whose supplied code contradicts the status", async () => {
    for (const code of ["R2", "R7", "D1"]) {
      const res = await indexDraft({ "INDEX-4": code });
      expect(res.status).toBe(422);
      expect(((await res.json()) as any).error).toMatch(/belongs to another status: give one of H1, H2/);
    }
  });

  it("refuses a code that does not exist", async () => {
    const res = await indexDraft({ "INDEX-4": "Z9" });
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).error).toMatch(/not a result code/);
  });

  it("accepts a code that fits", async () => {
    const res = await indexDraft({ "INDEX-4": "H2" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ status: "Halal", code: "H2" });
  });
});
