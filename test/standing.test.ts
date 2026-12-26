import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { app } from "../src/index";
import { importCatalog } from "../src/catalog/load";
import { approve, reopen, returnWithNote } from "../src/review/approve";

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

// The Scholar's decision of 25 December 2026: a changed published fact always reaches him; new text alone needs the Checker's pass.
describe("a re-review with the same result but a changed record", () => {
  const PUB = { what: "a storage token", why: "It pays for a real service.", how: "Use it in permissible activities." };
  const check = async (id: string, verdict = "passed") => {
    const res = await app.request(`/checker/drafts/${id}`, { method: "POST", headers, body: JSON.stringify({
      verdict, summary: "Every page was opened and compared with the draft.", opened: ["https://example.org/ZERO-1", "https://example.org/ZERO-2"],
      problems: verdict === "passed" ? [] : [{ where: "summary", problem: "The new text says more than the source shows." }] }) }, env);
    expect(res.status).toBe(201);
    return (await res.json()) as any;
  };
  const published = async (id: string, over: Record<string, unknown> = {}) => {
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'UTIL')").bind(id, id, id).run();
    const first = await draft(id, over);
    await approve(db, first.rulingId, "Shariah Scholar");
    return first.rulingId as string;
  };

  it("a changed address waits for him, even after the Checker passes it", async () => {
    await published("FC-1");
    const re = await draft("FC-1", { networks: [{ network: "Ethereum", address: `0x${"b".repeat(40)}` }] });
    expect(re.standing.confirmed).toBe(false);
    expect(re.standing.reason).toContain(`New address on Ethereum: 0x${"b".repeat(40)}`);
    expect(re.standing.reason).toContain("Address no longer listed on Ethereum: 0x0000000000000000000000000000000000000001");
    expect((await check(re.rulingId)).published).toBe(false);
    expect(await signature(re.rulingId)).toBeNull();
  });

  it("an added or dropped address waits for him; another spelling of the same one does not", async () => {
    const one = { network: "Ethereum", address: `0x${"aB".repeat(20)}` }, two = { network: "Base", address: `0x${"2".repeat(40)}` };
    await published("FC-2", { networks: [one] });
    await published("FC-2B", { networks: [one] });
    expect((await draft("FC-2", { networks: [{ network: "ERC-20", address: one.address.toLowerCase() }] })).standing).toEqual({ confirmed: true });
    expect((await draft("FC-2B", { networks: [one, two] })).standing.reason).toContain("New address on Base");
  });

  it("new text alone is confirmed only once the Checker passes it", async () => {
    await published("FC-3");
    const re = await draft("FC-3", { publicFields: { ...PUB, why: "It pays for a real service that anyone can use." } });
    expect(re.standing).toEqual({ confirmed: false, reason: "Nothing changed but the public text: it is confirmed once the Checker has passed it" });
    expect(await signature(re.rulingId)).toBeNull();
    expect(await check(re.rulingId)).toEqual({ verdict: "passed", published: true });
    expect(await signature(re.rulingId)).toEqual({ role: "standing" });
  });

  it("text the Checker returns is not published; the redraft is, once it passes", async () => {
    await published("FC-4");
    const re = await draft("FC-4", { publicFields: { ...PUB, how: "Send it to a new site to claim." } });
    expect((await check(re.rulingId, "returned")).verdict).toBe("returned");
    expect(await signature(re.rulingId)).toBeNull();
    const again = await draft("FC-4", { supersedes: re.rulingId, publicFields: { ...PUB, how: "Use it for storage and other permissible activities." } });
    expect(again.standing.confirmed).toBe(false);
    expect((await check(again.rulingId)).published).toBe(true);
  });

  it("a redraft that follows his own note waits for him, and the Checker is told so (World Liberty, 26 December 2026)", async () => {
    await published("FC-10");
    const first = await draft("FC-10", { publicFields: { ...PUB, why: "Another reason." } });
    await returnWithNote(db, first.rulingId, "Keep it Halal, with the old reason.");
    const again = await draft("FC-10", { supersedes: first.rulingId, publicFields: { ...PUB, why: "A real service that people pay for." } });
    expect(again.standing.confirmed).toBe(false);
    const said = await check(again.rulingId);
    expect(said).toMatchObject({ verdict: "passed", published: false });
    expect(said.reason).toMatch(/^Not published, it waits for the Scholar/);
    expect(await signature(again.rulingId)).toBeNull();
  });

  it("text the Checker marks for the Scholar stays with him", async () => {
    await published("FC-5");
    const re = await draft("FC-5", { publicFields: { ...PUB, know: "Rewards are not guaranteed." } });
    await check(re.rulingId, "attention");
    expect(await signature(re.rulingId)).toBeNull();
  });

  it("a redraft after a draft that gave another result stays with him", async () => {
    await published("FC-6");
    const other = await draft("FC-6", { answers: { ...UNCHANGED, "UTIL-OUT": "yes" } });
    expect(other.status).not.toBe("Halal");
    const back = await draft("FC-6");
    expect(back.standing.confirmed).toBe(false);
    expect((await check(back.rulingId)).published).toBe(false);
    expect(await signature(back.rulingId)).toBeNull();
  });

  it("a wrapped token pointed at another original waits for him", async () => {
    await published("FC-7");
    await published("FC-8");
    const WRAP = { "ZERO-1": "yes", "ZERO-2": "yes", "ZERO-3": "no", "ZERO-4": "no", "WRAP-1": "no", "WRAP-2": "no", "WRAP-3": "no", "WRAP-4": "no", "WRAP-OUT": "no" };
    for (const id of ["FC-W", "FC-X"]) {
      await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'WRAP')").bind(id, id, id).run();
      await approve(db, (await draft(id, { section: "WRAP", answers: WRAP, underlyingAssetId: "FC-7" })).rulingId, "Shariah Scholar");
    }
    expect((await draft("FC-W", { section: "WRAP", answers: WRAP, underlyingAssetId: "FC-7" })).standing).toEqual({ confirmed: true });
    expect((await draft("FC-X", { section: "WRAP", answers: WRAP, underlyingAssetId: "FC-8" })).standing.reason).toContain("The token it copies: FC-7 (FC-7) before, FC-8 (FC-8) now.");
  });

  it("a changed company or metal waits for him", async () => {
    for (const [id, cls] of [["FC-G", "GOLD"], ["FC-S", "STOCK"]]) await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, ?)").bind(id, id, id, cls).run();
    const { recordChanges } = await import("../src/review/published");
    for (const [id, asset] of [["g1", "FC-G"], ["g2", "FC-G"], ["s1", "FC-S"], ["s2", "FC-S"]])
      await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', 'Halal', 'H1', '2026-12-01')").bind(id, asset).run();
    for (const id of ["g1", "s1"]) await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'S', '2026-12-02')").bind(id).run();
    await db.batch([
      db.prepare("INSERT INTO ruling_metal (ruling_id, metal) VALUES ('g1', 'gold'), ('g2', 'silver')"),
      db.prepare("INSERT INTO ruling_company (ruling_id, name, stock_ticker, exchange) VALUES ('s1', 'Acme', 'ACM', 'NYSE'), ('s2', 'Acme Two', 'ACM', 'NYSE')"),
    ]);
    const c = await recordChanges(db, ["g2", "s2"]);
    expect(c.get("g2")!.facts).toEqual(["The metal: gold before, silver now."]);
    expect(c.get("s2")!.facts).toEqual(["The company: Acme (ACM, NYSE) before, Acme Two (ACM, NYSE) now."]);
  });

  it("the Checker is told what changed, with the text clients have now", async () => {
    await published("FC-9");
    const re = await draft("FC-9", { networks: [{ network: "Base", address: `0x${"3".repeat(40)}` }], publicFields: { ...PUB, what: "a token for storage" } });
    const d = await (await app.request(`/checker/drafts/${re.rulingId}`, { headers }, env)).json<any>();
    expect(d.textChanged).toBe(true);
    expect(d.changedFacts).toHaveLength(2);
    expect(d.publishedRuling).toMatchObject({ status: "Halal", what: "a storage token" });
  });
});
