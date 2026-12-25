import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { app } from "../src/index";
import { importCatalog } from "../src/catalog/load";
import { namesToken } from "../src/identity";
import { listsCheck, LISTS_OPENED } from "../src/health";
import { Comparison } from "../src/views/pages";

// The engine catches these itself, so the Scholar does not have to (19 December 2026): a review filed under the wrong
// token, a changed published ruling shown as new, and a list of copies or wrapped tokens that stops moving.
const db = env.DB;
const headers = { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" };
const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers, body: JSON.stringify(body) }, env);
const error = async (r: Response) => ((await r.json()) as any).error as string;

describe("a text names its own token", () => {
  const t = (name: string, ticker: string, text: string) => namesToken({ name, ticker }, [text]);
  it("by ticker, full name, or a distinctive word of the name", () => {
    expect(t("RWUSD", "RWUSD", "RWUSD is a Binance product.")).toBe(true);
    expect(t("Circle Internet Group Tokenized Stock (Ondo)", "CRCLon", "Each token tracks one Circle share.")).toBe(true);
    expect(t("Toncoin", "GRAM", "Gram, formerly Toncoin, is the coin of TON.")).toBe(true);
    expect(t("Titan's Tap", "TIT", "Titan's Tap is a game.")).toBe(true);
  });
  it("not by a generic word, or by a short ticker that is also an ordinary word", () => {
    expect(t("RWUSD", "RWUSD", "Titan's Tap is a tapping game on Solana.")).toBe(false);
    expect(t("Harmony", "ONE", "It is one of many game tokens.")).toBe(false);
    expect(t("Harmony", "ONE", "Holders stake ONE.")).toBe(true);
    expect(t("Game Coin", "GMC", "The game's coin pays for items.")).toBe(false);
  });
});

describe("a review filed under the wrong token is refused", () => {
  const answers = { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no", "GAME-1": "no" };
  const draft = (assetId: string) => post("/analyst/drafts", {
    assetId, section: "UTIL", confidence: "High", answers: { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no", "UTIL-1": "no", "UTIL-2": "no", "UTIL-OUT": "no" },
    evidence: Object.fromEntries([...Object.keys(answers), "UTIL-1", "UTIL-2", "UTIL-OUT"].map((id) => [id, { evidence: "The official site.", sourceUrl: `https://example.org/${id}`, accessedAt: "2026-12-19" }])),
    briefing: { project: "Titan's Tap is a tapping game played inside a messaging app.", token: "Its token pays for items and upgrades inside the game.",
      findings: ["The token buys items in the game.", "No wagering is offered to players."], uncertain: [], otherSide: { point: "The project could change its terms later, which would then call for another ruling.", serious: false }, reasoning: "No check found a concern, so the last line of the table gives Halal." },
    networks: [{ network: "Solana", address: "ecc8k" }],
    publicFields: { what: "a token for a tapping game", why: "It pays for items in the game.", how: "Use it inside the game." },
  });
  beforeAll(async () => {
    await importCatalog(db, fixture as any);
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('SC-RW', 'RWUSD', 'RWUSD', 'FIAT'), ('SC-TT', 'Titan''s Tap', 'TIT', 'UTIL')").run();
  });
  it("a draft: refused for the wrong token and logged there, accepted for the right one", async () => {
    const wrong = await draft("SC-RW");
    expect(wrong.status).toBe(422);
    expect(await error(wrong)).toMatch(/submitted for SC-RW, which is RWUSD \(RWUSD\), but nothing in it names that token/);
    expect(await db.prepare("SELECT 1 FROM rulings WHERE asset_id = 'SC-RW'").first()).toBeNull();
    expect((await draft("SC-TT")).status).toBe(201);
  });
  it("a question, but a question about no particular token is accepted", async () => {
    const q = { question: "Which table should rule this game token?", about: "Titan's Tap is a tapping game.", facts: [{ text: "The token buys items.", source: "https://example.org" }],
      noRuling: "Asked before the review.", rule: { explanation: "The rulebook asks what the token is mainly used for; that decides its result." }, places: [{ label: "Official website", url: "https://example.org", lookFor: "The section on what the token is for." }] };
    expect(await error(await post("/analyst/questions", { ...q, assetId: "SC-RW" }))).toMatch(/This question was submitted for SC-RW/);
    expect((await post("/analyst/questions", { ...q, assetId: "SC-TT" })).status).toBe(201);
    expect((await post("/analyst/questions", q)).status).toBe(201);
    const again = await post("/analyst/questions", { ...q, question: "Is this game token Halal?", assetId: "SC-TT" });
    expect(again.status).toBe(409);
    expect(await error(again)).toMatch(/already waiting for the Scholar/);
  });
});

describe("the To do list compares with the published ruling", () => {
  const text = (r: Record<string, unknown>) => String(Comparison({ r })).replace(/<[^>]+>/g, "");
  it("a change to a published ruling is never shown as new", () => {
    expect(text({ pub_status: "Haram", status: "Halal" })).toBe("Changes the published ruling: Haram → Halal");
    expect(text({ pub_status: "Haram", old_status: "Halal", status: "Halal" })).toContain("Changes the published ruling");
    expect(text({ old_status: "Halal", status: "Haram" })).toBe("Changed: Halal → Haram");
    expect(text({ pub_status: "Halal", status: "Halal" })).toContain("Same as before");
    expect(text({ status: "Halal" })).toContain("New: no earlier status");
  });
});

describe("the copies and wrapped-token lists must move", () => {
  const after = (days: number) => new Date(Date.parse(LISTS_OPENED) + days * 24 * 3600_000);
  it("is green with nothing to do, then amber after 2 days and red after 4 with no progress, and green once work arrives", async () => {
    expect(await listsCheck(db, after(9))).toMatchObject({ level: "green", reason: "Nothing waiting." });
    for (const [id, ticker, cls] of [["SC-ETH", "ETH", "NATIVE"], ["SC-WBTC", "WBTC", "WRAP"]]) {
      await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, ?)").bind(id, ticker, ticker, cls).run();
      await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', 'Halal', 'H1', '2026-12-01T00:00:00Z')").bind(`${id}-r`, id).run();
      await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', '2026-12-01T01:00:00Z')").bind(`${id}-r`).run();
    }
    expect((await listsCheck(db, after(1))).level).toBe("green");
    const amber = await listsCheck(db, after(3));
    expect(amber.level).toBe("amber");
    // Only ETH and WBTC are approved here: ETH's four priority copies and WBTC's one count.
    expect(amber.reason).toMatch(/no progress for over 2 days on: copies you asked for first \(5\)/);
    expect(amber.reason).toContain("wrapped tokens not linked to their original (1)");
    expect((await listsCheck(db, after(5))).level).toBe("red");
    const at = after(4.5).toISOString();
    await db.batch([
      db.prepare("INSERT INTO copy_surveys (asset_id, found, note, at) VALUES ('SC-ETH', 0, NULL, ?)").bind(at),
      db.prepare("INSERT INTO wrap_link_proposals (id, copy_asset_id, original_asset_id, has_feature, note, at) VALUES ('SC-p', 'SC-WBTC', 'SC-ETH', 0, 'x', ?)").bind(at),
    ]);
    expect((await listsCheck(db, after(5))).reason).not.toContain("wrapped tokens not linked");
    await db.prepare("INSERT INTO copies (id, original_asset_id, name, ticker, kind, created_at) VALUES ('SC-ETH-C01', 'SC-ETH', 'Wrapped Ether', 'WETH', 'wrapped_native', ?)").bind(at).run();
    await db.prepare(`INSERT INTO copy_checks (id, copy_id, backing_held_by, backing_name, backing_verifiable, added_feature, chain_ids, addresses, summary, evidence, created_at)
      VALUES ('SC-k', 'SC-ETH-C01', 'bridge contract', 'WETH contract', 'yes', 'no', '[1]', '[]', 's', '[]', ?)`).bind(at).run();
    expect((await listsCheck(db, after(5))).level).toBe("green");
  });
});
