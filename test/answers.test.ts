import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { app } from "../src/index";
import { importCatalog } from "../src/catalog/load";
import { approve, isPublic, Refused, reopen, returnWithNote } from "../src/review/approve";
import { chooseAnswer } from "../src/review/answers";
import { QuestionsPage } from "../src/views/pages";

// The Scholar comes last and once (agreed 20 December 2026): each question brings a finished ruling for every answer,
// the Checker tests it first, and choosing an answer publishes exactly the text he read.
const db = env.DB;
const headers = { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" };
const get = async (p: string) => (await (await app.request(p, { headers }, env)).json()) as any;
const post = (p: string, body: unknown, e = env) => app.request(p, { method: "POST", headers, body: JSON.stringify(body) }, e);
const error = async (r: Response) => ((await r.json()) as any).error as string;
const BY = "Shariah Scholar";
const url = (id: string) => `https://example.org/${id}`;
const IDS = ["ZERO-1", "ZERO-2", "ZERO-3", "ZERO-4", "GAME-2", "GAME-OUT"];

const ask = (assetId: string, over: Record<string, unknown> = {}) => ({
  assetId, question: "Is betting the heart of this game, or only a side feature?",
  about: `${assetId} is the token of a tapping game. Players earn it and spend it on items.`,
  facts: [{ text: "Betting is one of ten uses.", source: url("uses") }], notFound: ["How much of the play is betting."],
  rule: { checkId: "GAME-1", explanation: "A game whose core is gambling is Haram. A side feature does not change the ruling." },
  places: [{ label: "White paper", url: url("paper"), lookFor: "The list of token uses, under Betting." }],
  draft: {
    section: "GAME", confidence: "Medium", answers: { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no", "GAME-2": "no", "GAME-OUT": "no" },
    evidence: Object.fromEntries(IDS.map((id) => [id, { evidence: `x ${id}`, sourceUrl: url(id), accessedAt: "2026-12-20" }])),
    briefing: { project: `${assetId} is a game played inside a messaging app by many people.`, token: "Players earn the token and spend it on items in the game.", findings: ["Betting is offered.", "Tapping is the main game."], uncertain: [] },
    networks: [{ network: "Ethereum", address: "0x0000000000000000000000000000000000000001" }], publicFields: { what: "the token of a tapping game" },
  },
  options: [
    { label: "Only a side feature", answers: { "GAME-1": "no" }, publicFields: { why: "The game is permissible and betting is optional.", how: "Play, but do not bet." }, reasoning: "Betting is not the core, so the last line of the table gives Halal." },
    { label: "The heart of the game", answers: { "GAME-1": "yes" }, publicFields: { why: "The game is built around betting.", how: "Avoid holding or using it." }, reasoning: "Betting is the core mechanic, and the rulebook makes that Haram." },
    { label: "It cannot be known", answers: { "GAME-1": "not_found" }, publicFields: { why: "It is not clear how much rests on betting.", how: "Better to avoid it for now." }, reasoning: "The fact was not found, and the rulebook makes that Doubtful." },
  ],
  ...over,
});
const asked = async (assetId: string, over = {}) => {
  const res = await post("/analyst/questions", ask(assetId, over));
  expect(res.status, await res.clone().text()).toBe(201);
  return (await res.json()) as { id: string; answers: { label: string; status: string; code: string }[] };
};
const PASS = { verdict: "passed", summary: "The sources support the facts and every answer.", problems: [], opened: [url("uses"), url("paper")] };
const BAD = { verdict: "returned", summary: "The white paper lists only nine uses.", opened: [url("uses")], problems: [{ where: "facts", problem: "The white paper lists nine uses, not ten.", sourceUrl: url("uses") }] };
const published = async (id: string) => (await db.prepare(`SELECT r.id, r.status, r.code FROM rulings r JOIN signatures s ON s.ruling_id = r.id WHERE r.asset_id = ?
  AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return') ORDER BY s.at DESC LIMIT 1`).bind(id).first<any>());

beforeAll(async () => {
  await importCatalog(db, fixture as any);
  for (let i = 1; i <= 9; i++) await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'GAME')").bind(`AN-${i}`, `AN-${i}`, `AN-${i}`).run();
});

describe("a question with finished answers", () => {
  it("derives each answer's result from the rulebook, within the free plan's queries, and stores no ruling", async () => {
    let n = 0;
    const wrap = (st: any): any => new Proxy(st, { get: (t, k) => k === "__in" ? t : k === "bind" ? (...a: any[]) => wrap(t.bind(...a))
      : ["first", "all", "run", "raw"].includes(k as string) ? (...a: any[]) => { n++; return t[k](...a); } : t[k] });
    const DB = new Proxy(db as any, { get: (t, k) => k === "prepare" ? (s: string) => wrap(t.prepare(s)) : k === "batch" ? (l: any[]) => { n++; return t.batch(l.map((x) => x.__in ?? x)); } : t[k].bind(t) });
    const res = await post("/analyst/questions", ask("AN-1"), { ...env, DB } as any);
    expect(res.status).toBe(201);
    expect(n).toBeLessThanOrEqual(30);
    expect(((await res.json()) as any).answers.map((a: any) => `${a.status} ${a.code}`)).toEqual(["Halal H1", "Haram R3", "Doubtful D1"]);
    expect(await db.prepare("SELECT 1 FROM rulings WHERE asset_id = 'AN-1'").first()).toBeNull();
  });

  it("is refused when an answer is unfinished, or would not pass as a draft", async () => {
    const o = ask("AN-2").options as any[];
    for (const [over, msg] of [
      [{ draft: undefined }, /draft is required/],
      [{ options: ["Yes", "No"] }, /options is required: two or 3 finished answers/],
      [{ options: [...o, { ...o[0], label: "A fourth" }] }, /two or 3/],
      [{ options: [o[0], { ...o[1], publicFields: { why: "Only why." } }] }, /Option 2 \("The heart of the game"\): publicFields.how is required/],
      [{ options: [o[0], { ...o[1], answers: {} }] }, /Option 2 .*answers is required/],
      [{ options: [o[0], { ...o[1], publicFields: { why: "Haram under R3.", how: "Avoid it." } }] }, /Option 2/],
      [{ options: [o[0], { ...o[0] }] }, /same label/],
      [{ draft: { ...ask("AN-2").draft, networks: [] } }, /networks is required/],
    ] as const) {
      const res = await post("/analyst/questions", ask("AN-2", over as any));
      expect(res.status, JSON.stringify(over)).toBe(422);
      expect(await error(res)).toMatch(msg);
    }
    expect(await db.prepare("SELECT 1 FROM questions WHERE asset_id = 'AN-2'").first()).toBeNull();
  });

  it("goes to the Checker first; the Scholar sees it once it has passed", async () => {
    const { id } = await asked("AN-3");
    const seen = async () => String(QuestionsPage({ open: (await rows()), answered: [] }));
    const rows = async () => (await db.prepare(`SELECT q.id, q.asset_id, a.name AS asset_name, q.question, q.context, q.options_json AS options, d.options AS finished, k.verdict AS own_verdict, k.summary AS own_summary, k.problems AS own_problems
      FROM questions q JOIN assets a ON a.id = q.asset_id JOIN question_drafts d ON d.question_id = q.id LEFT JOIN question_checks k ON k.question_id = q.id WHERE q.id = ?`).bind(id).all<any>()).results;
    expect(await seen()).not.toContain("/choose");
    expect(await seen()).toContain("With the Checker first");
    const item = (await get("/checker/queue")).questions.find((x: any) => x.questionId === id);
    expect(item.assetId).toBe("AN-3");
    const full = await get(`/checker/questions/${id}`);
    expect(full.options.map((o: any) => o.status)).toEqual(["Halal", "Haram", "Doubtful"]);
    expect(full.options[0]).toMatchObject({ why: "The game is permissible and betting is optional.", answers: { "GAME-1": "no" } });
    expect(full.draft.evidence["ZERO-1"].sourceUrl).toBe(url("ZERO-1"));
    expect(await error(await post(`/checker/questions/${id}`, { ...PASS, opened: [url("uses")] }))).toMatch(/at least 2 of the pages/);
    expect((await post(`/checker/questions/${id}`, PASS)).status).toBe(201);
    const html = await seen();
    expect(html).toContain(`action="/desk/questions/${id}/choose"`);
    expect(html).toContain("✓ Publish as Haram");
    expect(html).toContain("Better to avoid it for now.");
    expect(html).toContain("None of these fits");
  });

  it("choosing publishes exactly that text, once, with nothing left to redraft or check", async () => {
    const id = (await db.prepare("SELECT id FROM questions WHERE asset_id = 'AN-3'").first<{ id: string }>())!.id;
    await chooseAnswer(db, id, 1, BY);
    expect(await published("AN-3")).toEqual({ id, status: "Haram", code: "R3" });
    const text = await db.prepare("SELECT what, why, how FROM public_fields WHERE ruling_id = ?").bind(id).first();
    expect(text).toEqual({ what: "the token of a tapping game", why: "The game is built around betting.", how: "Avoid holding or using it." });
    const own = await db.prepare("SELECT answer, source_url FROM ruling_checks WHERE ruling_id = ? AND check_id = 'GAME-1'").bind(id).first();
    expect(own).toEqual({ answer: "yes", source_url: `scholar-answer:${id}` });
    expect(await db.prepare("SELECT answer, applied FROM questions WHERE id = ?").bind(id).first()).toEqual({ answer: "The heart of the game", applied: 1 });
    expect((await get("/analyst/answers")).some((a: any) => a.asset_id === "AN-3")).toBe(false);
    expect((await get("/checker/queue")).drafts.some((d: any) => d.assetId === "AN-3")).toBe(false);
    await expect(chooseAnswer(db, id, 0, BY)).rejects.toThrow(/already been answered/);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM rulings WHERE asset_id = 'AN-3'").first<{ n: number }>())!.n).toBe(1);
  });

  it("stands in for the token's draft: no second draft, approval, return or reopening while it waits", async () => {
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('AN-4-old', 'AN-4', '1.0', 'Halal', 'H1', '2026-12-10')").run();
    const { id } = await asked("AN-4");
    const { draft } = ask("AN-4");
    expect((await post("/analyst/drafts", { ...draft, assetId: "AN-4" })).status).toBe(409);
    await expect(approve(db, "AN-4-old", BY)).rejects.toThrow(/waiting with finished answers/);
    await expect(returnWithNote(db, "AN-4-old", "No")).rejects.toThrow(/waiting with finished answers/);
    expect((await get("/checker/queue")).drafts.some((d: any) => d.assetId === "AN-4")).toBe(false);
    await chooseAnswer(db, id, 0, BY);
    expect(await db.prepare("SELECT supersedes FROM rulings WHERE id = ?").bind(id).first()).toEqual({ supersedes: "AN-4-old" });
    expect(await published("AN-4")).toMatchObject({ status: "Halal" });
  });

  it("a published token stays as it is until he chooses, and cannot be reopened meanwhile", async () => {
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('AN-5-pub', 'AN-5', '1.0', 'Halal', 'H1', '2026-12-01')").run();
    await approve(db, "AN-5-pub", BY);
    const { id } = await asked("AN-5");
    expect(await isPublic(db, "AN-5-pub")).toBe(true);
    await expect(reopen(db, "AN-5-pub", "Look again", false)).rejects.toThrow(Refused);
    await chooseAnswer(db, id, 2, BY);
    expect(await published("AN-5")).toMatchObject({ status: "Doubtful", code: "D1" });
  });

  it("publishes nothing if the rulebook changed, or something newer was decided, after he was asked", async () => {
    const { id } = await asked("AN-6");
    await db.prepare("UPDATE catalog_checks SET if_yes = 'Doubtful, D2' WHERE id = 'GAME-1'").run();
    await expect(chooseAnswer(db, id, 1, BY)).rejects.toThrow(/now gives Doubtful \(D2\), not Haram \(R3\) as shown. Nothing was published/);
    await db.prepare("UPDATE catalog_checks SET if_yes = 'Haram, R3' WHERE id = 'GAME-1'").run();
    expect(await db.prepare("SELECT 1 FROM rulings WHERE asset_id = 'AN-6'").first()).toBeNull();
    await db.prepare("INSERT INTO questions (id, asset_id, question, answer, answered_at) VALUES ('AN-6-n', 'AN-6', 'Reopened by the Scholar: x', 'Check again', '2099-01-01')").run();
    await expect(chooseAnswer(db, id, 1, BY)).rejects.toThrow(/another instruction/);
  });
});

describe("a question returned by the Checker", () => {
  it("never reaches the Scholar: it goes to the redrafts with the note, and after two returns he sees it with the problems", async () => {
    const first = await asked("AN-7");
    expect(await (await post(`/checker/questions/${first.id}`, BAD)).json()).toEqual({ verdict: "returned" });
    const re = (await get("/analyst/queue")).redrafts.find((r: any) => r.assetId === "AN-7");
    expect(re.note).toContain("The white paper lists nine uses, not ten.");
    expect(re.note).toContain('You asked: "Is betting the heart');
    await expect(chooseAnswer(db, first.id, 0, BY)).rejects.toThrow(/already been answered/);
    const second = await asked("AN-7");
    expect((await get("/analyst/queue")).redrafts.some((r: any) => r.assetId === "AN-7")).toBe(false); // asked again: off the list
    expect(((await (await post(`/checker/questions/${second.id}`, BAD)).json()) as any).verdict).toBe("returned");
    const third = await asked("AN-7");
    expect(await (await post(`/checker/questions/${third.id}`, BAD)).json()).toMatchObject({ verdict: "attention", reason: expect.stringMatching(/already been returned 2 times/) });
    expect(await db.prepare("SELECT answer FROM questions WHERE id = ?").bind(third.id).first()).toEqual({ answer: null });
  });
});

describe("a copy check", () => {
  it("is tested by the Checker, and a return goes to the AI Analyst without the Scholar", async () => {
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('AN-8-r', 'AN-8', '1.0', 'Halal', 'H1', '2026-12-01')").run();
    await approve(db, "AN-8-r", BY);
    const copy = { originalAssetId: "AN-8", name: "Wrapped AN-8", ticker: "WAN8", kind: "wrapped", backingHeldBy: "issuer", backingName: "The issuer", backingVerifiable: "yes", addedFeature: "no",
      chainIds: [1], addresses: [{ chainId: 1, address: "0x" + "1".repeat(40) }], summary: "A wrapped form, backed one for one.",
      evidence: [url("c1"), url("c2")].map((sourceUrl) => ({ text: "It shows the backing.", sourceUrl, accessedAt: "2026-12-20" })) };
    const a = (await (await post("/analyst/copies", copy)).json()) as any;
    const item = (await get("/checker/queue")).copies.find((x: any) => x.copyId === a.copyId);
    const full = await get(`/checker/copies/${item.checkId}`);
    expect(full).toMatchObject({ backingHeldBy: "issuer", chainIds: [1], originalName: "AN-8" });
    expect(await error(await post(`/checker/copies/${item.checkId}`, { ...PASS, opened: [url("c1")] }))).toMatch(/at least 2/);
    expect(((await (await post(`/checker/copies/${item.checkId}`, { ...BAD, problems: [{ where: "backing", problem: "The page shows no reserves at all." }] })).json()) as any).verdict).toBe("returned");
    const back = (await get("/analyst/queue")).copies.returned.find((x: any) => x.copyId === a.copyId);
    expect(back.note).toContain("The page shows no reserves at all.");
    await post("/analyst/copies", { ...copy, copyId: a.copyId });
    const again = (await get("/checker/queue")).copies.find((x: any) => x.copyId === a.copyId);
    expect((await post(`/checker/copies/${again.checkId}`, { ...PASS, opened: [url("c1"), url("c2")] })).status).toBe(201);
    expect((await get("/checker/queue")).copies.some((x: any) => x.copyId === a.copyId)).toBe(false);
  });
});
