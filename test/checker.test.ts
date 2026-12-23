import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { app } from "../src/index";
import { importCatalog } from "../src/catalog/load";
import { approve, returnWithNote } from "../src/review/approve";
import { checkerCheck, CHECKER_OPENED } from "../src/health";
import { CheckTag } from "../src/views/pages";

// The Checker: an independent second look at each waiting draft (agreed with the Scholar on 19 December 2026).
const db = env.DB;
const headers = { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" };
const get = async (p: string) => (await (await app.request(p, { headers }, env)).json()) as any;
const post = (p: string, body: unknown) => app.request(p, { method: "POST", headers, body: JSON.stringify(body) }, env);
const error = async (r: Response) => ((await r.json()) as any).error as string;
const ANSWERS = { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no", "UTIL-1": "no", "UTIL-2": "no", "UTIL-OUT": "no" };
const url = (id: string) => `https://example.org/${id}`;
async function draft(assetId: string, over: Record<string, unknown> = {}) {
  const res = await post("/analyst/drafts", { assetId, section: "UTIL", confidence: "High", answers: ANSWERS,
    evidence: Object.fromEntries(Object.keys(ANSWERS).map((id) => [id, { evidence: `x ${id}`, sourceUrl: url(id), accessedAt: "2026-12-19" }])),
    briefing: { project: "The project runs a cloud storage service that people pay for.", token: `${assetId} pays for storage on the network.`,
      findings: ["The token pays for storage.", "No interest is attached to it."], uncertain: [], otherSide: { point: "The project could change its terms later, which would then call for another ruling.", serious: false }, reasoning: "No check found a concern, so the table's last line gives Halal." },
    networks: [{ network: "Ethereum", address: "0x0000000000000000000000000000000000000001" }],
    publicFields: { what: "a storage token", why: "It pays for a real service.", how: "Use it in permissible activities." }, ...over });
  expect(res.status).toBe(201);
  return ((await res.json()) as any).rulingId as string;
}
const opened = [`${url("ZERO-1")}/`, url("UTIL-1") + "#top"];
const PASS = { verdict: "passed", summary: "The sources support every answer in this draft.", problems: [], opened };
const BAD = { verdict: "returned", summary: "The site says holders receive lending income.", opened,
  problems: [{ where: "UTIL-1", problem: "The docs page says that holders are paid from lending.", sourceUrl: url("UTIL-1") }] };
const verdict = (id: string, b: unknown) => post(`/checker/drafts/${id}`, b);

beforeAll(async () => {
  await importCatalog(db, fixture as any);
  for (const id of ["CK-1", "CK-2", "CK-3", "CK-4"]) await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'UTIL')").bind(id, id, id).run();
});

describe("the Checker's door", () => {
  it("needs the key, is not counted as an AI Analyst check-in, and offers no way to draft or approve", async () => {
    expect((await app.request("/checker/queue", {}, env)).status).toBe(401);
    expect((await app.request("/checker/queue", { headers }, env)).status).toBe(200);
    expect(await db.prepare("SELECT 1 FROM meta WHERE key = 'analyst_seen'").first()).toBeNull();
    for (const p of ["/checker/drafts", "/checker/drafts/x/approve"]) expect((await post(p, {})).status).toBe(404);
  });

  it("lists a waiting draft and gives it in full", async () => {
    const id = await draft("CK-1");
    const q = await get("/checker/queue");
    expect(q.total).toBe(1);
    expect(q.drafts[0]).toMatchObject({ rulingId: id, assetId: "CK-1", status: "Halal" });
    const d = await get(`/checker/drafts/${id}`);
    expect(d.answers.find((a: any) => a.checkId === "UTIL-1")).toMatchObject({ answer: "no", sourceUrl: url("UTIL-1") });
    expect(d.publicFields.what).toBe("a storage token");
    expect(d.briefing.token).toContain("CK-1");
    expect(d.scholarInstruction).toBeNull();
  });

  it("refuses a pass without opened sources, a pass with problems, and a return without one", async () => {
    const id = (await get("/checker/queue")).drafts[0].rulingId;
    expect(await error(await verdict(id, { ...PASS, opened: [url("ZERO-1"), "https://elsewhere.org"] }))).toMatch(/at least 2 of the pages it cites/);
    expect(await error(await verdict(id, { ...PASS, problems: BAD.problems }))).toMatch(/cannot pass/);
    expect(await error(await verdict(id, { ...BAD, problems: [] }))).toMatch(/at least one problem/);
    expect(await error(await verdict(id, { ...PASS, verdict: "approved" }))).toMatch(/verdict must be/);
  });

  it("a pass marks the draft and approves nothing; it is given once", async () => {
    const id = (await get("/checker/queue")).drafts[0].rulingId;
    expect((await verdict(id, PASS)).status).toBe(201);
    expect(await db.prepare("SELECT 1 FROM signatures WHERE ruling_id = ?").bind(id).first()).toBeNull();
    expect((await get("/checker/queue")).total).toBe(0);
    expect(await error(await verdict(id, PASS))).toMatch(/already been checked/);
    await approve(db, id, "Shariah Scholar");
    expect((await verdict(id, BAD)).status).toBe(422); // a published ruling is out of its reach
  });
});

describe("a return by the Checker", () => {
  it("goes to the AI Analyst's redrafts with the Scholar's instruction kept, and cannot be cited as the Scholar's answer", async () => {
    const first = await draft("CK-2");
    await returnWithNote(db, first, "Use the UTIL table");
    const second = await draft("CK-2", { supersedes: first });
    expect((await get(`/checker/drafts/${second}`)).scholarInstruction.answer).toBe("Use the UTIL table");
    expect(await (await verdict(second, BAD)).json()).toEqual({ verdict: "returned" });
    const re = (await get("/analyst/queue")).redrafts.find((r: any) => r.assetId === "CK-2");
    expect(re.supersedes).toBe(second);
    expect(re.note).toContain("[UTIL-1] The docs page says that holders are paid from lending.");
    expect(re.note).toContain('"Use the UTIL table"');
    const cites = { evidence: Object.fromEntries(Object.keys(ANSWERS).map((id) => [id, { evidence: "x", sourceUrl: id === "ZERO-1" ? `scholar-answer:${re.questionId}` : url(id), accessedAt: "2026-12-19" }])) };
    const res = await post("/analyst/drafts", { assetId: "CK-2", section: "UTIL", confidence: "High", answers: ANSWERS, ...cites,
      briefing: { project: "The project runs a cloud storage service that people pay for.", token: "CK-2 pays for storage on the network.", otherSide: { point: "The project could change its terms later, which would then call for another ruling.", serious: false }, findings: ["One finding.", "Two findings."], reasoning: "No check found a concern in the whole table." },
      networks: [{ network: "Ethereum", address: "0x1" }], publicFields: { what: "a", why: "b", how: "c" } });
    expect(await error(res)).toMatch(/not an answered question/);
  });

  it("after two returns in a row the draft goes to the Scholar with the problems shown", async () => {
    const a = await draft("CK-3");
    expect(((await (await verdict(a, BAD)).json()) as any).verdict).toBe("returned");
    const b = await draft("CK-3");
    expect(((await (await verdict(b, BAD)).json()) as any).verdict).toBe("returned");
    const c = await draft("CK-3");
    expect(await (await verdict(c, BAD)).json()).toMatchObject({ verdict: "attention", reason: expect.stringMatching(/already been returned 2 times/) });
    expect(await db.prepare("SELECT 1 FROM events WHERE ruling_id = ? AND type = 'Return'").bind(c).first()).toBeNull();
  });

  it("leaves a draft with a question waiting for the Scholar on his desk", async () => {
    const id = await draft("CK-4");
    await db.prepare("INSERT INTO questions (id, asset_id, question) VALUES ('CK-q', 'CK-4', 'Which table?')").run();
    expect(((await (await verdict(id, BAD)).json()) as any).verdict).toBe("attention");
  });
});

describe("the fixes of 21 December 2026", () => {
  it("serves the standing decisions, the bStocks decision among them", async () => {
    const d = (await get("/checker/decisions")).decisions;
    expect(d.find((x: any) => x.topic.includes("bStocks")).decision).toMatch(/does not by itself make ownership unconfirmed/);
  });

  it("a new draft naming an older ruling still replaces the token's open draft, so only one waits", async () => {
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('CK-5', 'CK-5', 'CK-5', 'UTIL')").run();
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('CK-5-pub', 'CK-5', '1.0', 'Halal', 'H1', '2026-12-01')").run();
    await approve(db, "CK-5-pub", "Shariah Scholar");
    const first = await draft("CK-5", { supersedes: "CK-5-pub" });
    const second = await draft("CK-5", { supersedes: "CK-5-pub" });
    expect(await db.prepare("SELECT supersedes FROM rulings WHERE id = ?").bind(second).first()).toEqual({ supersedes: first });
    expect((await get("/checker/queue")).drafts.filter((x: any) => x.assetId === "CK-5").map((x: any) => x.rulingId)).toEqual([second]);
    expect((await verdict(second, PASS)).status).toBe(201);
  });
});

describe("what the Scholar sees", () => {
  it("a tag per draft, and a self-check when drafts wait too long", async () => {
    const tag = (v?: string) => String(CheckTag({ r: { check_verdict: v } })).replace(/<[^>]+>/g, "");
    expect([tag("passed"), tag("attention"), tag()]).toEqual(["✓ Checked", "The Checker found a problem", "Not checked yet"]);
    const after = (d: number) => new Date(Date.parse(CHECKER_OPENED) + d * 864e5);
    expect((await checkerCheck(db, after(9))).reason).toBe("Everything waiting has been checked.");
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('CK-old', 'CK-2', '1.0', 'Halal', 'H1', '2026-12-18T00:00:00Z')").run();
    expect((await checkerCheck(db, after(1))).level).toBe("green");
    expect((await checkerCheck(db, after(3))).level).toBe("amber");
    expect((await checkerCheck(db, after(5))).level).toBe("red");
  });
});
