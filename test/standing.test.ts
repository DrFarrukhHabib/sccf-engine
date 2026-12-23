import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { app } from "../src/index";
import { importCatalog } from "../src/catalog/load";
import { approve, reopen } from "../src/review/approve";

// Unchanged re-reviews are confirmed under the Scholar's standing approval (his decision of 10 December 2026, review item 12).
const db = env.DB;
const headers = { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" };
const ZERO_OK = { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no" };
const UNCHANGED = { ...ZERO_OK, "UTIL-1": "no", "UTIL-2": "no", "UTIL-OUT": "no" };
const BRIEF = {
  project: "The project runs a cloud storage service that people pay for with its token.",
  token: "The token is used to pay for storage on the network; holders receive nothing else.",
  findings: ["The token pays for a real storage service.", "No interest or gambling product is attached to it."],
  uncertain: [], otherSide: { point: "The project could change its terms later, which would then call for another ruling.", serious: false }, reasoning: "No check in the utility table found a concern, so the table's last line gives Halal.",
};
async function draft(assetId: string, over: Record<string, unknown> = {}) {
  const answers = (over.answers as Record<string, string>) ?? UNCHANGED;
  const evidence = Object.fromEntries(Object.keys(answers).map((id) => [id, { evidence: `x ${id}`, sourceUrl: `https://example.org/${id}`, accessedAt: "2026-12-01" }]));
  const res = await app.request("/analyst/drafts", { method: "POST", headers, body: JSON.stringify({
    assetId, section: "UTIL", confidence: "High", answers, evidence, briefing: { ...BRIEF, token: `${assetId} is used to pay for storage on the network.` }, networks: [{ network: "Ethereum", address: "0x0000000000000000000000000000000000000001" }],
    publicFields: { what: "a storage token", why: "It pays for a real service.", how: "Use it in permissible activities." }, ...over }) }, env);
  expect(res.status).toBe(201);
  return (await res.json()) as any;
}
const signature = (id: string) => db.prepare("SELECT role FROM signatures WHERE ruling_id = ?").bind(id).first<{ role: string }>();

beforeAll(async () => {
  await importCatalog(db, fixture as any);
  for (const id of ["ST-1", "ST-2", "ST-3", "ST-4"])
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'UTIL')").bind(id, id, id).run();
  for (const id of ["ST-1", "ST-2", "ST-3", "ST-4"]) {
    const first = await draft(id);
    expect(first.standing).toBeUndefined(); // a first review is never confirmed automatically
    await approve(db, first.rulingId, "Shariah Scholar");
  }
});

describe("standing approval of re-reviews", () => {
  it("an unchanged re-review is confirmed at once and published", async () => {
    const before = await db.prepare("SELECT id FROM rulings WHERE asset_id = 'ST-1'").first<{ id: string }>();
    const re = await draft("ST-1");
    expect(re.standing).toEqual({ confirmed: true });
    expect(await signature(re.rulingId)).toEqual({ role: "standing" });
    const row = await db.prepare("SELECT review_type, supersedes FROM rulings WHERE id = ?").bind(re.rulingId).first<any>();
    expect(row).toEqual({ review_type: "Re-review", supersedes: before!.id });
  });

  it("a re-review with a changed answer waits on the desk, with the reason", async () => {
    const re = await draft("ST-2", { answers: { ...UNCHANGED, "UTIL-OUT": "not_found" } });
    expect(re.standing.confirmed).toBe(false);
    expect(await signature(re.rulingId)).toBeNull();
  });

  it("Low confidence waits on the desk", async () => {
    const re = await draft("ST-3", { confidence: "Low" });
    expect(re.standing).toEqual({ confirmed: false, reason: "Low confidence always goes to the Scholar" });
  });

  it("a redraft answering the Scholar's reopen note always goes back to him, even if unchanged", async () => {
    const pub = await db.prepare("SELECT r.id FROM rulings r JOIN signatures s ON s.ruling_id = r.id WHERE r.asset_id = 'ST-4'").first<{ id: string }>();
    await reopen(db, pub!.id, "Check whether the storage service lends deposits", false);
    const re = await draft("ST-4");
    expect(re.standing).toEqual({ confirmed: false, reason: "This redraft answers your return or reopen note, so you decide it" });
    expect(await signature(re.rulingId)).toBeNull();
  });
});
