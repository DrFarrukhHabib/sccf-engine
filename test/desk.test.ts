import { explorerUrl, RichText } from "../src/views/explain";
import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import { createDesk } from "../src/routes/desk";
import { app as engine } from "../src/index";
import { approve, isPublic } from "../src/review/approve";
import { hashKey } from "../src/auth/keys";
import catalogFixture from "./fixtures/catalog-v1.json";
import { importCatalog } from "../src/catalog/load";

const db = env.DB;
const ORIGIN = "https://engine.example";
const CFG = { teamDomain: "test.cloudflareaccess.com", aud: "test-aud", email: "scholar@example.com" };
let jwk: JsonWebKey;
let privateKey: CryptoKey;

const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function token(claims: Record<string, unknown> = {}, key = privateKey, kid = "k1") {
  const head = enc({ alg: "RS256", kid });
  const body = enc({ aud: [CFG.aud], iss: `https://${CFG.teamDomain}`, email: CFG.email, exp: Math.floor(Date.now() / 1000) + 600, ...claims });
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

let app: Hono<any>;
async function desk(path: string, init: RequestInit & { jwt?: string | null } = {}) {
  const jwt = init.jwt === undefined ? await token() : init.jwt;
  const headers: Record<string, string> = { Origin: ORIGIN, ...(init.headers as Record<string, string>) };
  if (jwt) headers["Cf-Access-Jwt-Assertion"] = jwt;
  return app.request(`${ORIGIN}${path}`, { ...init, headers }, env);
}
const form = (data: Record<string, string>) => ({ method: "POST", body: new URLSearchParams(data), headers: { "Content-Type": "application/x-www-form-urlencoded" } });

async function ruling(id: string, over: { supersedes?: string; code?: string } = {}) {
  await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, supersedes, created_at)
    VALUES (?, 'SCCF-0104', '1.0', 'Halal', ?, 'High', ?, 'FIAT-6', ?, '2026-11-19')`).bind(id, over.code ?? "H2", over.supersedes ? "Re-review" : "First", over.supersedes ?? null).run();
}
const answer = (id: string, check: string, a: string) =>
  db.prepare("INSERT INTO ruling_checks (ruling_id, check_id, answer) VALUES (?, ?, ?)").bind(id, check, a).run();

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"],
  )) as CryptoKeyPair;
  privateKey = pair.privateKey;
  jwk = { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey), kid: "k1" } as JsonWebKey;
  app = new Hono().route("/desk", createDesk({ config: () => CFG, keys: async () => [jwk] }));
  // The Checker comes first: here it passes every draft and copy check as it arrives, except where a test says otherwise.
  await db.batch([
    db.prepare("CREATE TRIGGER test_checker_drafts AFTER INSERT ON rulings WHEN NEW.id NOT LIKE 'CKD-%' BEGIN INSERT INTO draft_checks VALUES (NEW.id, NEW.asset_id, 'passed', 'Sources support it.', '[]', '[]', '2026-12-20'); END"),
    db.prepare("CREATE TRIGGER test_checker_copies AFTER INSERT ON copy_checks WHEN NEW.id NOT LIKE 'CKD-%' BEGIN INSERT INTO copy_reviews VALUES (NEW.id, NEW.copy_id, 'passed', 'Sources support it.', '[]', '[]', '2026-12-20'); END"),
  ]);
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')"),
    db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0104', 'USD Coin', 'USDC', 'FIAT')"),
  ]);
});

describe("links on the ruling page", () => {
  it("never makes a script link clickable", async () => {
    await db.batch([
      db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, card_url, created_at) VALUES ('LINK-2', 'SCCF-0104', '1.0', 'Halal', 'H2', 'javascript:alert(document.domain)', '2026-11-19')"),
      db.prepare("INSERT INTO ruling_checks (ruling_id, check_id, answer, source_url) VALUES ('LINK-2', 'FIAT-1', 'no', 'javascript:alert(1)')"),
      db.prepare("INSERT INTO ruling_checks (ruling_id, check_id, answer, source_url) VALUES ('LINK-2', 'FIAT-2', 'no', 'https://www.circle.com/transparency')"),
    ]);
    const html = await (await desk("/desk/rulings/LINK-2")).text();
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).not.toContain("Ruling report");
    expect(html).toContain('href="https://www.circle.com/transparency"');
  });
});

describe("Cloudflare Access", () => {
  it("no Access token gives 403", async () => {
    expect((await desk("/desk/queue", { jwt: null })).status).toBe(403);
  });

  it("a forged, expired, wrong-audience or wrong-person token gives 403", async () => {
    const other = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"],
    )) as CryptoKeyPair;
    for (const jwt of [
      await token({}, other.privateKey),
      await token({ exp: Math.floor(Date.now() / 1000) - 10 }),
      await token({ aud: ["someone-else"] }),
      await token({ email: "intruder@example.com" }),
      "not.a.jwt",
    ]) expect((await desk("/desk/queue", { jwt })).status).toBe(403);
  });

  it("the Scholar's token gets in", async () => {
    expect((await desk("/desk/queue")).status).toBe(200);
  });

  it("a form post from another site is refused", async () => {
    await ruling("D-csrf");
    const res = await desk("/desk/rulings/D-csrf/approve", { ...form({}), headers: { ...form({}).headers, Origin: "https://evil.example" } });
    expect(res.status).toBe(403);
    expect(await isPublic(db, "D-csrf")).toBe(false);
  });
});

describe("desk pages", () => {
  it("the queue lists drafts and returned items, not approved ones", async () => {
    await ruling("D-draft");
    await ruling("D-done");
    await approve(db, "D-done", "Shariah Scholar");
    await ruling("D-back");
    await desk("/desk/rulings/D-back/return", form({ note: "Check the reward terms" }));
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain("D-draft");
    expect(html).toContain("D-back");
    expect(html).toContain("Check the reward terms");
    expect(html).not.toContain("D-done");
  });

  it("approve from the desk makes the ruling public", async () => {
    await ruling("D-approve");
    const res = await desk("/desk/rulings/D-approve/approve", form({}));
    expect(res.status).toBe(303);
    expect(await isPublic(db, "D-approve")).toBe(true);
  });

  it("return without a note is refused", async () => {
    await ruling("D-nonote");
    expect((await desk("/desk/rulings/D-nonote/return", form({ note: " " }))).status).toBe(422);
  });

  it("a re-review shows only the changed checks", async () => {
    await ruling("D-prev");
    await answer("D-prev", "FIAT-1", "no");
    await answer("D-prev", "FIAT-4", "no");
    await approve(db, "D-prev", "Shariah Scholar");
    await ruling("D-new", { supersedes: "D-prev" });
    await answer("D-new", "FIAT-1", "no");
    await answer("D-new", "FIAT-4", "not_found");
    const html = await (await desk("/desk/rulings/D-new")).text();
    const changes = html.slice(html.indexOf('id="changes"'), html.indexOf("</table>", html.indexOf('id="changes"')));
    expect(changes).toContain("FIAT-4");
    expect(changes).not.toContain("FIAT-1");
  });

  it("creating a client key shows it once and stores only its hash", async () => {
    const html = await (await desk("/desk/keys", form({ name: "Najm", preliminary: "on" }))).text();
    const key = html.match(/sccf_[A-Za-z0-9_-]{43}/)?.[0];
    expect(key).toBeDefined();
    const row = await db.prepare("SELECT key_hash, preliminary FROM api_clients WHERE name = 'Najm'").first<{ key_hash: string; preliminary: number }>();
    expect(row).toEqual({ key_hash: await hashKey(key!), preliminary: 1 });
    expect(JSON.stringify(await db.prepare("SELECT * FROM api_clients").all())).not.toContain(key!);
    expect(await (await desk("/desk/keys")).text()).not.toContain(key!);
  });

  it("the card page renders the public card and internal fields, with print styles", async () => {
    await ruling("D-card");
    await db.prepare("INSERT INTO public_fields (ruling_id, what, card_json) VALUES ('D-card', 'a dollar stablecoin', ?)").bind(JSON.stringify({
      statusLabel: "Halal", usageLine: "Exchange it on the spot.",
      tiles: [{ title: "Is it an asset?", result: "Pass", line: "Yes." }, { title: "What it is", result: "Pass", line: "What it is: a dollar stablecoin." },
        { title: "Core Shariah test", result: "Pass", line: "Permissible." }, { title: "Rewards and use", result: "Pass", line: "No special conditions on rewards or use." }],
      activity: { hold: "Yes", buySell: "Spot only", payments: "Yes", rewards: "-", lend: "No (riba)", liquidity: "Yes" },
      footer: "Preliminary: prepared with AI. Powered by Azka Advisors.",
    })).run();
    const html = await (await desk("/desk/rulings/D-card/card")).text();
    expect(html).toContain("Is it an asset?");
    expect(html).toContain("Powered by Azka Advisors.");
    expect(html).toContain("@media print");
    expect(html).toContain("H2");
  });

  it("the questions page has an answer box for open questions, and an answer is saved", async () => {
    await db.prepare("INSERT OR IGNORE INTO questions (id, asset_id, question, context, options_json) VALUES ('Q-1', 'SCCF-0104', 'Which class?', 'Some context', '[\"EXCH\",\"UTIL\"]')").run();
    const page = await (await desk("/desk/questions")).text();
    expect(page).toContain('action="/desk/questions/Q-1/answer"');
    expect(page).toContain("<textarea");
    expect(page).toContain("Some context");
    expect(page).toContain("EXCH");
    const res = await desk("/desk/questions/Q-1/answer", form({ answer: "UTIL" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/desk/questions");
    const row = await db.prepare("SELECT answer FROM questions WHERE id = 'Q-1'").first<{ answer: string }>();
    expect(row?.answer).toBe("UTIL");
    expect(await (await desk("/desk/questions")).text()).not.toContain('action="/desk/questions/Q-1/answer"');
  });

  const draft = (id: string, asset: string, status: string, code: string, confidence = "High") =>
    db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES (?, ?, '1.0', ?, ?, ?, 'First', 'EXCH-1', '2026-11-24')`).bind(id, asset, status, code, confidence).run();

  it("the queue is a To do list: questions first, then changed drafts, then matching ones", async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0901', 'Match Coin', 'MAT', 'UTIL', 'Halal', 'H1')"),
      db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0902', 'Change Coin', 'CHG', 'EXCH', 'Halal', 'H1')"),
      db.prepare("INSERT OR IGNORE INTO questions (id, asset_id, question) VALUES ('Q-todo', 'SCCF-0902', 'Which table?')"),
    ]);
    await draft("D-match", "SCCF-0901", "Halal", "H1");
    await draft("D-change", "SCCF-0902", "Haram", "R1");
    const html = await (await desk("/desk/queue")).text();
    const at = (t: string) => html.indexOf(t);
    expect(at("Which table?")).toBeGreaterThan(-1);
    expect(at("Which table?")).toBeLessThan(at("D-change"));
    expect(at("D-change")).toBeLessThan(at("D-match"));
    expect(html).toContain("Halal → Haram");
    expect(html).toContain("Same as before");
  });

  it("each matching draft has its own Approve button beside Open; changed drafts do not", async () => {
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain('action="/desk/rulings/D-match/approve"');
    expect(html).not.toContain('action="/desk/rulings/D-change/approve"');
    const res = await desk("/desk/rulings/D-match/approve", form({ back: "/desk/queue" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/desk/queue");
    expect(await isPublic(db, "D-match")).toBe(true);
  });

  it("Approve all matching approves only High-confidence matches with the same code, not marked for the Scholar, with no open question", async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0903', 'Asked Coin', 'ASK', 'UTIL', 'Halal', 'H1')"),
      db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0904', 'Unsure Coin', 'UNS', 'UTIL', 'Halal', 'H1')"),
      db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0905', 'Flagged Coin', 'FLG', 'UTIL', 'Halal', 'H1')"),
      db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0906', 'Recoded Coin', 'RCD', 'UTIL', 'Halal', 'H1')"),
      db.prepare("INSERT OR IGNORE INTO questions (id, asset_id, question) VALUES ('Q-ask', 'SCCF-0903', 'Open point')"),
    ]);
    await draft("D-asked", "SCCF-0903", "Halal", "H1");
    await draft("D-unsure", "SCCF-0904", "Halal", "H1", "Medium");
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, send_to_scholar, created_at) VALUES ('D-flag2', 'SCCF-0905', '1.0', 'Halal', 'H1', 'High', 1, '2026-11-25')").run();
    await draft("D-recoded", "SCCF-0906", "Halal", "H2");
    await draft("D-match2", "SCCF-0901", "Halal", "H1");
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain("The button approves: MAT.");
    const res = await desk("/desk/approve-matching", form({}));
    expect(res.status).toBe(303);
    expect(await isPublic(db, "D-match2")).toBe(true);
    for (const id of ["D-change", "D-asked", "D-unsure", "D-flag2", "D-recoded"]) expect(await isPublic(db, id)).toBe(false);
  });

  it("a draft page compares with the old system, shows its open question with an answer box, and links back", async () => {
    const html = await (await desk("/desk/rulings/D-change")).text();
    expect(html).toContain("Old system");
    expect(html).toContain('href="/desk/queue"');
    expect(html).toContain('action="/desk/questions/Q-todo/answer"');
    const res = await desk("/desk/questions/Q-todo/answer", form({ answer: "EXCH", back: "/desk/rulings/D-change" }));
    expect(res.headers.get("Location")).toBe("/desk/rulings/D-change");
    const off = await desk("/desk/questions/Q-ask/answer", form({ answer: "x", back: "https://evil.example/" }));
    expect(off.headers.get("Location")).toBe("/desk/questions");
  });

  it("every page has the four main tabs, with the older pages kept apart", async () => {
    for (const p of ["/desk/inbox", "/desk/tokens", "/desk/system", "/desk/queue", "/desk/questions", "/desk/rules", "/desk/keys"]) {
      const html = await (await desk(p)).text();
      for (const tab of ["inbox", "tokens", "rulebook", "system"]) expect(html).toContain(`href="/desk/${tab}"`);
      expect(html.slice(html.indexOf("Old pages"))).toContain('href="/desk/queue"');
    }
  });

  it("a rule proposal can be approved or rejected from the desk, once", async () => {
    await db.prepare("INSERT OR IGNORE INTO rule_proposals (id, title, proposed) VALUES ('rp-1', 'Test rule', 'New wording')").run();
    expect(await (await desk("/desk/rules")).text()).toContain('action="/desk/rules/rp-1/decide"');
    const res = await desk("/desk/rules/rp-1/decide", form({ decision: "approved", note: "Agreed" }));
    expect(res.status).toBe(303);
    const row = await db.prepare("SELECT decision, note FROM rule_proposals WHERE id = 'rp-1'").first<{ decision: string; note: string }>();
    expect(row).toEqual({ decision: "approved", note: "Agreed" });
    expect((await desk("/desk/rules/rp-1/decide", form({ decision: "rejected" }))).status).toBe(303);
    expect((await db.prepare("SELECT decision FROM rule_proposals WHERE id = 'rp-1'").first<{ decision: string }>())?.decision).toBe("approved");
    expect((await desk("/desk/rules/rp-1/decide", form({ decision: "maybe" }))).status).toBe(422);
  });

  it("each offered option is a clickable button that fills the answer box, plus an Other choice", async () => {
    await db.prepare("INSERT OR IGNORE INTO questions (id, asset_id, question, options_json) VALUES ('Q-chips', 'SCCF-0104', 'Pick one', '[\"Halal H2 (row 5)\",\"Haram R2\"]')").run();
    const page = await (await desk("/desk/questions")).text();
    expect(page).toContain('data-fill="Halal H2 (row 5)"');
    expect(page).toContain('data-fill="Haram R2"');
    expect(page).toContain('data-other');
    expect(page).toMatch(/<script>[^<]*data-fill/);
  });

  it("the To do page shows the wave's progress: approved, drafted, to go", async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO waves (id, frozen_at, size, snapshot_at) VALUES (1, '2026-11-24T10:00:00Z', 3, '2026-11-24T03:17:00Z')"),
      db.prepare("INSERT OR IGNORE INTO wave_items (wave, rank, cmc_id, symbol, name) VALUES (1, 1, 'c-mat', 'MAT', 'Match Coin')"),
      db.prepare("INSERT OR IGNORE INTO wave_items (wave, rank, cmc_id, symbol, name) VALUES (1, 2, 'c-chg', 'CHG', 'Change Coin')"),
      db.prepare("INSERT OR IGNORE INTO wave_items (wave, rank, cmc_id, symbol, name) VALUES (1, 3, 'c-zzz', 'ZZZ', 'Unknown Coin')"),
    ]);
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain("Top 3 list");
    expect(html).toContain('data-approved="1"');
    expect(html).toContain('data-drafted="1"');
    expect(html).toContain('data-togo="1"');
  });

  it("the Scholar can ask for a token from the desk", async () => {
    const res = await desk("/desk/requests/token", form({ name: "World Liberty USD", ticker: "USD1", note: "From the WLFI answer" }));
    expect(res.status).toBe(303);
    const row = await db.prepare("SELECT type, text, status FROM requests WHERE type = 'scholar-token'").first<Record<string, string>>();
    expect(row).toEqual({ type: "scholar-token", text: "World Liberty USD (USD1): From the WLFI answer", status: "open" });
    expect((await desk("/desk/requests/token", form({ name: "", ticker: "" }))).status).toBe(422);
  });

  it("freezing the next wave takes the top N of the latest ranking", async () => {
    await db.batch([
      db.prepare("INSERT INTO market_snapshots (taken_at, cmc_id, symbol, name, rank) VALUES ('2026-12-30T03:17:00Z', 'a', 'AAA', 'A', 1)"),
      db.prepare("INSERT INTO market_snapshots (taken_at, cmc_id, symbol, name, rank) VALUES ('2026-12-30T03:17:00Z', 'b', 'BBB', 'B', 2)"),
      db.prepare("INSERT INTO market_snapshots (taken_at, cmc_id, symbol, name, rank) VALUES ('2026-12-30T03:17:00Z', 'c', 'CCC', 'C', 3)"),
    ]);
    expect((await desk("/desk/waves", form({ size: "2" }))).status).toBe(303);
    const w = await db.prepare("SELECT id, size, snapshot_at FROM waves ORDER BY id DESC LIMIT 1").first<Record<string, unknown>>();
    expect(w).toEqual({ id: 2, size: 2, snapshot_at: "2026-12-30T03:17:00Z" });
    const items = await db.prepare("SELECT symbol FROM wave_items WHERE wave = 2 ORDER BY rank").all<{ symbol: string }>();
    expect(items.results.map((r) => r.symbol)).toEqual(["AAA", "BBB"]);
    expect((await desk("/desk/waves", form({ size: "0" }))).status).toBe(422);
  });

  it("a draft replaced by a newer one leaves the desk, and review types read cleanly", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0905', 'Twice Coin', 'TWC', 'UTIL', 'Halal', 'H1')").run();
    await draft("D-twice-old", "SCCF-0905", "Halal", "H1");
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, supersedes, created_at)
      VALUES ('D-twice-new', 'SCCF-0905', '1.0', 'Doubtful', 'D2', 'High', 'Re-review', 'UTIL-2', 'D-twice-old', '2026-11-25')`).run();
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain("/desk/rulings/D-twice-new");
    expect(html).not.toContain("/desk/rulings/D-twice-old");
    expect(html).not.toContain("Re-review review");
  });

  it("the draft page shows exactly what users will read", async () => {
    await db.prepare("INSERT OR IGNORE INTO public_fields (ruling_id, what, why, how, know, usage_line, card_json) VALUES ('D-change', 'an exchange token', 'Its platform is built on interest.', 'Do not hold it.', 'No concerns found.', 'Do not hold, buy or trade it.', '{\"statusLabel\":\"Haram\",\"usageLine\":\"Do not hold, buy or trade it.\"}')").run();
    const html = await (await desk("/desk/rulings/D-change")).text();
    expect(html).toContain("What users will read");
    expect(html).toContain("Its platform is built on interest.");
    expect(html).toContain("Do not hold, buy or trade it.");
  });

  it("a published ruling can be withdrawn from its page, with a note", async () => {
    const html = await (await desk("/desk/rulings/D-match")).text();
    expect(html).toContain('action="/desk/rulings/D-match/withdraw"');
    expect((await desk("/desk/rulings/D-match/withdraw", form({ note: "New facts" }))).status).toBe(303);
    expect(await isPublic(db, "D-match")).toBe(false);
  });

  it("the client keys page shows when each client last used its key and today's requests", async () => {
    const html = await (await desk("/desk/keys")).text();
    expect(html).toContain("Last used");
    expect(html).toContain("Requests today");
  });

  it("lists questions, rule proposals and the tokens; the old Approved address leads to Tokens", async () => {
    for (const p of ["/desk/questions", "/desk/rules", "/desk/tokens"]) expect((await desk(p)).status).toBe(200);
    expect((await desk("/desk/library")).headers.get("Location")).toBe("/desk/tokens");
  });
});

describe("weekly report on the desk", () => {
  it("the Scholar's desk serves the same weekly report as the analyst door, behind Access", async () => {
    const res = await desk("/desk/report?days=7");
    expect(res.status).toBe(200);
    const r = (await res.json()) as any;
    expect(r.days).toBe(7);
    expect(r).toHaveProperty("backfillRemaining");
    expect((await desk("/desk/report", { jwt: null })).status).not.toBe(200);
  });
});

describe("Najm Screener names on the desk", () => {
  it("the desk is the Scholar's Desk of Najm Screener, with plain-English page names", async () => {
    const html = await (await desk("/desk/system")).text();
    expect(html).toContain("Scholar&#39;s Desk");
    expect(html).toContain("Najm Screener");
    expect(html).toContain("API keys");
    expect(html).toContain("Rule changes");
    expect(html).not.toContain("SCCF Review Desk");
    expect(html).not.toContain("Azka");
  });
});

describe("questions are easy to read", () => {
  it("a structured question shows the short question, what the token is, the facts found with sources, and what was not found", async () => {
    const ctx = JSON.stringify({
      about: "CARDS is the platform token of a trading-card business.",
      facts: [{ text: "Its main product is a random card pack (gacha).", source: "https://docs.example.com/product-info" }, { text: "Fixed supply of 2 billion." }],
      notFound: ["The share of revenue from the gacha"],
    });
    await db.prepare("INSERT INTO questions (id, asset_id, question, context, options_json) VALUES ('Q-struct', 'SCCF-0104', 'Which table should rule CARDS?', ?, '[\"EXCH\",\"UTIL\"]')").bind(ctx).run();
    const html = await (await desk("/desk/questions")).text();
    expect(html).toContain("Which table should rule CARDS?");
    expect(html).toContain("What this token is");
    expect(html).toContain("CARDS is the platform token of a trading-card business.");
    expect(html).toContain("<li>Its main product is a random card pack (gacha).");
    expect(html).toContain('href="https://docs.example.com/product-info"');
    expect(html).toContain("Not found");
    expect(html).toContain("<li>The share of revenue from the gacha</li>");
    // A question asked before pages to check were required lists its facts' sources instead, naming the site.
    expect(html).toContain("Check it yourself");
    expect(html).toContain("docs.example.com ↗");
  });

  it("the rule, the meaning of each result, and the pages to check stand beside the question", async () => {
    const ctx = JSON.stringify({
      about: "The game's site is titanstap.io and its docs are at https://docs.titanstap.io/paper.",
      facts: [{ text: "Betting is one of ten uses.", source: "https://docs.titanstap.io/paper" }], notFound: [],
      rule: { checkId: "GAME-1", wording: "Is the game built on chance?", explanation: "A game whose core is gambling is Haram." },
      places: [{ label: "White paper", url: "https://docs.titanstap.io/paper", lookFor: "The list of token uses, under Betting." }, { label: "Bad", url: "javascript:alert(1)", lookFor: "never shown" }],
    });
    await db.prepare("INSERT INTO questions (id, asset_id, question, context, options_json) VALUES ('Q-rule', 'SCCF-0104', 'Is betting the core?', ?, '[\"Yes: Haram (R3)\",\"No: Halal (H1)\"]')").bind(ctx).run();
    const html = await (await desk("/desk/questions")).text();
    expect(html).toContain("A game whose core is gambling is Haram.");
    expect(html).toContain("<q>Is the game built on chance?</q>");
    expect(html).toContain("Gambling, loot boxes, prediction and decision markets.");
    expect(html).toContain("/desk/rulebook#table-GAME");
    expect(html).toContain("White paper ↗");
    expect(html).toContain("The list of token uses, under Betting.");
    expect(html).toContain('<a href="https://titanstap.io" target="_blank" rel="noopener noreferrer">titanstap.io</a> and its docs');
    expect(html).toContain('>https://docs.titanstap.io/paper</a>.');
    expect(html).not.toContain("javascript:alert");
  });

  it("finds web addresses in text, and explorer pages for contract addresses", () => {
    const links = (t: string) => [...String(RichText({ text: t })).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(links("See https://a.io/x(1), or a.gitbook.io/b. Write to me@mail.com about v1.2 and Node.js")).toEqual(["https://a.io/x(1)", "https://a.gitbook.io/b"]);
    expect(links("(https://b.org/p)")).toEqual(["https://b.org/p"]);
    expect(explorerUrl("Base", "0x" + "a".repeat(40))).toBe("https://basescan.org/token/0x" + "a".repeat(40));
    expect(explorerUrl("Ethereum", "native")).toBeNull();
    expect(explorerUrl(42161, "0x" + "e".repeat(40))).toBeNull();
    expect(explorerUrl("Solana", "So11111111111111111111111111111111111111112")).toBe("https://solscan.io/token/So11111111111111111111111111111111111111112");
    expect(explorerUrl("Arbitrum Nova", "0x" + "a".repeat(40))).toBeNull();
  });

  it("an older plain-text question keeps its line breaks", async () => {
    await db.prepare("INSERT INTO questions (id, asset_id, question, context) VALUES ('Q-plain', 'SCCF-0104', 'Plain one', ?)").bind("First line.\nSecond line.").run();
    const html = await (await desk("/desk/questions")).text();
    expect(html).toContain("<p>First line.</p><p>Second line.</p>");
  });
});

describe("reopening a published ruling", () => {
  const publish = async (asset: string, ruling: string) => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES (?, ?, ?, 'FIAT', 'Halal', 'H2')").bind(asset, `Coin ${asset}`, asset.slice(-3)).run();
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES (?, ?, '1.0', 'Doubtful', 'D5', 'Medium', 'First', 'FIAT-4', '2026-11-26')`).bind(ruling, asset).run();
    await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', '2026-11-27T05:00:00Z')").bind(ruling).run();
  };

  it("the Tokens list links each token to its record, and the record to its ruling", async () => {
    await publish("SCCF-0977", "P-1");
    expect(await (await desk("/desk/tokens")).text()).toContain('href="/desk/tokens/SCCF-0977"');
    expect(await (await desk("/desk/tokens/SCCF-0977")).text()).toContain('href="/desk/rulings/P-1"');
  });

  it("a published ruling page offers to reopen it, with a note", async () => {
    const html = await (await desk("/desk/rulings/P-1")).text();
    expect(html).toContain('action="/desk/rulings/P-1/reopen"');
    expect((await desk("/desk/rulings/P-1/reopen", form({ note: "", action: "withdraw" }))).status).toBe(422);
  });

  it("reopen and withdraw now: the ruling stops being public and the AI Analyst gets the Scholar's instruction as an answer", async () => {
    const res = await desk("/desk/rulings/P-1/reopen", form({ note: "FIAT-4 should be no: the past finding was settled.", action: "withdraw" }));
    expect(res.status).toBe(303);
    expect(await isPublic(db, "P-1")).toBe(false);
    const q = await db.prepare("SELECT question, answer, answered_at, applied, ruling_id FROM questions WHERE asset_id = 'SCCF-0977'").first<any>();
    expect(q).toMatchObject({ question: "Reopened by the Scholar: redraft this token following the answer.", answer: "FIAT-4 should be no: the past finding was settled.", applied: 0, ruling_id: "P-1" });
    expect(q.answered_at).toBeTruthy();
  });

  it("reopen and keep public: the ruling stays public until the new one is approved", async () => {
    await publish("SCCF-0951", "P-2");
    expect((await desk("/desk/rulings/P-2/reopen", form({ note: "Check the new audit.", action: "keep" }))).status).toBe(303);
    expect(await isPublic(db, "P-2")).toBe(true);
    expect((await db.prepare("SELECT answer FROM questions WHERE asset_id = 'SCCF-0951'").first<any>())?.answer).toBe("Check the new audit.");
  });

  it("a draft that is not published cannot be reopened", async () => {
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES ('P-draft', 'SCCF-0951', '1.0', 'Halal', 'H2', 'High', 'Re-review', 'FIAT-6', '2026-11-27')`).run();
    expect((await desk("/desk/rulings/P-draft/reopen", form({ note: "x", action: "keep" }))).status).toBe(422);
  });
});

describe("returned drafts reach the AI Analyst", () => {
  it("returning a draft with a note gives the AI Analyst that note as an answer to act on", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0960', 'Returned Coin', 'RTC', 'EXCH')").run();
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES ('RT-1', 'SCCF-0960', '1.0', 'Doubtful', 'D1', 'Low', 'First', 'EXCH-4', '2026-12-03')`).run();
    expect((await desk("/desk/rulings/RT-1/return", form({ note: "Halal as a fee-discount token; holders should not stake it." }))).status).toBe(303);
    const q = await db.prepare("SELECT question, answer, applied, ruling_id, answered_at FROM questions WHERE asset_id = 'SCCF-0960'").first<any>();
    expect(q).toMatchObject({ question: "Returned by the Scholar: redraft this token following the answer.", answer: "Halal as a fee-discount token; holders should not stake it.", applied: 0, ruling_id: "RT-1" });
    expect(q.answered_at).toBeTruthy();
  });
});

describe("sorting the desk tables", () => {
  it("the drafts table can be sorted by its columns, with result, old system and confidence given sortable values", async () => {
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain('class="sortable"');
    expect(html).toMatch(/<th[^>]*data-sortable[^>]*>New result<\/th>/);
    expect(html).toMatch(/<th[^>]*data-sortable[^>]*>Confidence<\/th>/);
    expect(html).toMatch(/data-sort="[1-3]"/);
    expect(html).toContain("function sortTable");
  });

  it("the Tokens table can be sorted by token, result and stage", async () => {
    const html = await (await desk("/desk/tokens")).text();
    expect(html).toContain('class="sortable"');
    for (const col of ["Token", "Users see", "Stage"]) expect(html).toMatch(new RegExp(`<th[^>]*data-sortable[^>]*>${col}</th>`));
    expect(html).toMatch(/data-sort="\d-[HDRS]\d"/);
  });
});

describe("the token page reads like a report", () => {
  it("shows the AI Analyst's briefing in full sentences and an 'In short' sentence explaining the result", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0970', 'Brief Coin', 'BRF', 'FIAT', 'Halal', 'H2')").run();
    const briefing = JSON.stringify({
      project: "Brief Coin is a dollar stablecoin issued by a company in the British Virgin Islands.",
      token: "Each coin is meant to be worth one dollar and is backed by the issuer's reserves.",
      findings: ["A US regulator found in 2021 that the issuer made misleading statements about its reserves.", "The matter was settled the same year."],
      uncertain: ["Whether any new finding has been made since."],
      reasoning: "The fraud check counts a regulator's finding, so the table gives Doubtful for proven fraud.",
      otherSide: { point: "The matter was settled, which could suggest Halal.", serious: true },
    });
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, class, confidence, review_type, deciding_check, created_at, briefing)
      VALUES ('BR-9', 'SCCF-0970', '1.0', 'Doubtful', 'D5', 'FIAT', 'Medium', 'Re-review', 'FIAT-4', '2026-12-04', ?)`).bind(briefing).run();
    const html = await (await desk("/desk/rulings/BR-9")).text();
    expect(html).toContain("In short");
    expect(html).toMatch(/Doubtful \(D5: proven fraud, manipulation or deception\)/);
    expect(html).toContain("because the AI Analyst answered");
    expect(html).toContain("AI Analyst&#39;s briefing");
    expect(html).toContain("What it is");
    // The report comes first; the exact rule and the engine's account are folded below it.
    const at = (t: string) => html.indexOf(t);
    expect(at("Why Doubtful")).toBeGreaterThan(0);
    expect(at("Why Doubtful")).toBeLessThan(at("The exact rule, and how the engine applied it"));
    expect(at("The exact rule, and how the engine applied it")).toBeLessThan(at("In short"));
    expect(html).toContain("The facts are fairly certain");
    expect(html).toContain("<li>The matter was settled the same year.</li>");
    expect(html).toContain("What could not be confirmed");
    expect(html).toContain("The matter was settled, which could suggest Halal.");
    expect(html).toContain("Needs your judgment");
  });

  it("an older draft without a briefing says so", async () => {
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, class, confidence, review_type, deciding_check, created_at)
      VALUES ('BR-10', 'SCCF-0970', '1.0', 'Halal', 'H2', 'FIAT', 'High', 'Re-review', 'FIAT-6', '2026-12-04')`).run();
    expect(await (await desk("/desk/rulings/BR-10")).text()).toContain("written before briefings were required");
  });

  it("the desk carries the Najm look: the star logo and a light/dark switch", async () => {
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain('class="logo"');
    expect(html).toContain("data:image/png;base64,");
    expect(html).toContain('id="theme-toggle"');
  });
});

describe("drafts waiting for the AI Analyst to apply an answer", () => {
  const setup = async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0980', 'Cronos', 'CRO', 'NATIVE', 'Halal', 'H2')").run();
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, class, confidence, review_type, deciding_check, created_at)
      VALUES ('W-1', 'SCCF-0980', '1.0', 'Haram', 'R2', 'NATIVE', 'High', 'Re-review', 'NATIVE-1', '2026-12-01T10:00:00Z')`).run();
    await db.prepare(`INSERT INTO questions (id, asset_id, question, answer, answered_at, applied)
      VALUES ('Q-W1', 'SCCF-0980', 'Is the chain built for derivatives?', 'No: it is a general chain; answer NATIVE-1 no.', '2026-12-02T09:00:00Z', 0)`).run();
  };

  it("the To do page lists them under 'Waiting for the AI Analyst', not among the drafts to review, with no Approve button", async () => {
    await setup();
    const html = await (await desk("/desk/queue")).text();
    const waiting = html.slice(html.indexOf("Waiting for the AI Analyst"));
    expect(html).toContain("Waiting for the AI Analyst");
    expect(waiting).toContain("Cronos (CRO)");
    expect(waiting).toContain("No: it is a general chain; answer NATIVE-1 no.");
    const toReview = html.slice(html.indexOf("Drafts that changed, or are new"), html.indexOf("Waiting for the AI Analyst"));
    expect(toReview).not.toContain("Cronos (CRO)");
    expect(html).not.toContain('action="/desk/rulings/W-1/approve"');
  });

  it("the token page shows a banner and no decision buttons; the engine refuses approving or returning it", async () => {
    const html = await (await desk("/desk/rulings/W-1")).text();
    expect(html).toContain("The AI Analyst will redraft it on its next run");
    expect(html).not.toContain('action="/desk/rulings/W-1/approve"');
    expect((await desk("/desk/rulings/W-1/approve", form({}))).status).toBe(422);
    expect((await desk("/desk/rulings/W-1/return", form({ note: "x" }))).status).toBe(422);
  });

  it("once the AI Analyst submits a newer draft, that draft is back in the normal list", async () => {
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, class, confidence, review_type, deciding_check, created_at, supersedes)
      VALUES ('W-2', 'SCCF-0980', '1.0', 'Halal', 'H1', 'NATIVE', 'High', 'Re-review', 'NATIVE-5', '2026-12-03T10:00:00Z', 'W-1')`).run();
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain('href="/desk/rulings/W-2"');
    expect(html.indexOf('href="/desk/rulings/W-2"')).toBeLessThan(html.indexOf("Waiting for the AI Analyst") === -1 ? Infinity : html.indexOf("Waiting for the AI Analyst"));
  });
});

describe("the Rulebook and code tooltips", () => {
  beforeAll(async () => { await importCatalog(db, catalogFixture as any); });

  it("the Rulebook tab shows every code with its plain name, every type's questions from the live catalog, and the standing decisions", async () => {
    const html = await (await desk("/desk/rulebook")).text();
    expect(html).toContain('href="/desk/rulebook"');
    for (const code of ["H1", "H2", "D1", "D5", "R1", "R7", "S1"]) expect(html).toContain(`id="code-${code}"`);
    expect(html).toContain("Gambling, loot boxes, prediction and decision markets");
    expect(html).toContain("Currency-backed stablecoins");
    expect(html).toContain("Does the token itself pay or accrue interest?");
    expect(html).toContain("Scholar decides");
    expect(html).toContain("Fraud checks");
    expect(html).not.toContain("SHARE-1");
  });

  it("every code badge explains itself on hover and links to its card in the Rulebook", async () => {
    const html = await (await desk("/desk/tokens")).text();
    expect(html).toMatch(/<a class="code" href="\/desk\/rulebook#code-H[12]" data-tip="H[12]: Compliant/);
  });

  it("the Tokens page counts Halal, Doubtful, Haram, Check the company and each stage, and every count is a filter", async () => {
    const html = await (await desk("/desk/tokens")).text();
    for (const f of ["Haram", "Check the company", "you", "checker", "analyst"]) expect(html).toContain(`data-filter="${f}"`);
    // The total stands beside them and is their sum: tokens with a published result.
    const n = (f: string) => Number(new RegExp(`data-filter="${f}"[^>]*>.*?<b>(\\d+)</b>`).exec(html)![1]);
    expect(n("screened")).toBe(n("Halal") + n("Doubtful") + n("Haram") + n("Check the company"));
    expect(n("screened")).toBeGreaterThan(0);
    expect(html).toMatch(/data-filter="Halal"/);
    expect(html).toMatch(/data-filter="Doubtful"/);
    expect(html).toMatch(/<tr data-status="(Halal|Doubtful|Haram)"/);
  });
});

describe("returned drafts show when they were returned and when the AI Analyst last checked in", () => {
  it("the Returned section shows the date returned, the analyst's last check-in and its next run", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0992', 'Late Coin', 'LTE', 'EXCH')").run();
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES ('LT-1', 'SCCF-0992', '1.0', 'Doubtful', 'D1', 'Low', 'First', 'EXCH-4', '2026-12-08T10:00:00Z')`).run();
    expect((await desk("/desk/rulings/LT-1/return", form({ note: "Explain the games." }))).status).toBe(303);
    await db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('analyst_seen', '2026-12-09T22:15:00.000Z')").run();
    const html = await (await desk("/desk/queue")).text();
    const ret = html.slice(html.indexOf("Returned or reopened, waiting for a new draft"));
    expect(ret).toContain("Late Coin (LTE)");
    expect(ret).toMatch(/Returned<\/th>/);
    expect(ret).toContain("AI Analyst last checked in");
    expect(ret).toContain("Thu 10 Dec, 02:15");
    expect(ret).toContain("Next run");
  });
});

describe("section 3 shows which drafts one click approves", () => {
  it("rows that 'Approve these' will approve are marked; others are not", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0993', 'Marked Coin', 'MKD', 'NATIVE', 'Halal', 'H1')").run();
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0994', 'Plain Coin', 'PLN', 'NATIVE', 'Halal', 'H1')").run();
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES ('MK-1', 'SCCF-0993', '1.0', 'Halal', 'H1', 'High', 'First', 'NATIVE-5', '2026-12-09')`).run();
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES ('MK-2', 'SCCF-0994', '1.0', 'Halal', 'H1', 'Medium', 'First', 'NATIVE-5', '2026-12-09')`).run();
    const html = await (await desk("/desk/queue")).text();
    const sec = html.slice(html.indexOf("Drafts that match the earlier ruling"));
    expect(sec).toMatch(/<tr[^>]*data-eligible="1"[^>]*>(?:(?!<\/tr>)[\s\S])*Marked Coin \(MKD\)/);
    expect(sec).not.toMatch(/<tr[^>]*data-eligible="1"[^>]*>(?:(?!<\/tr>)[\s\S])*Plain Coin \(PLN\)/);
    expect(sec).toContain("In one-click approval");
    expect(sec).toMatch(/Approve the \d+ marked/);
  });
});

describe("the desk keeps your place", () => {
  it("row Approve buttons come back to their own section, and the engine accepts a section in the return address", async () => {
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain('name="back" value="/desk/queue#matching"');
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES ('NV-1', 'SCCF-0994', '1.0', 'Halal', 'H1', 'High', 'First', 'NATIVE-5', '2026-12-10')`).run();
    const res = await desk("/desk/rulings/NV-1/approve", form({ back: "/desk/queue#matching" }));
    expect(res.headers.get("Location")).toBe("/desk/queue#matching");
  });

  it("the page script remembers the scroll position and each table's sort order", async () => {
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain("desk-pos:");
    expect(html).toContain("desk-sort:");
  });
});

describe("the Tokens page has search and pages", () => {
  it("shows a search box for name or ticker and a pager of 50 tokens per page", async () => {
    const html = await (await desk("/desk/tokens")).text();
    expect(html).toContain('id="lib-search"');
    expect(html).toMatch(/placeholder="Search by name or ticker/);
    expect(html).toContain('data-page-size="50"');
    expect(html).toContain('id="lib-pager"');
  });
});

describe("the Rulebook is easy to read at a glance", () => {
  beforeAll(async () => { await importCatalog(db, catalogFixture as any); });

  it("the four steps are joined by arrows, and each table is drawn as a ladder of questions with coloured outcomes", async () => {
    const html = await (await desk("/desk/rulebook")).text();
    expect((html.match(/class="step-arrow"/g) ?? []).length).toBe(3);
    expect(html).toContain('class="ladder"');
    expect(html).toMatch(/class="rung"/);
    expect(html).toMatch(/class="yes-out Haram"/);
    expect(html).toContain('class="mini"');
    expect(html).toContain('class="jump"');
  });
});

describe("contract addresses on the ruling page", () => {
  it("shows the chains and addresses given with this draft, marked as checked by the protocol", async () => {
    await ruling("NET-0");
    await ruling("NET-1");
    await db.batch([
      db.prepare("INSERT INTO public_fields (ruling_id, what, why, how) VALUES ('NET-1', 'a dollar stablecoin', 'Because.', 'Spot only.')"),
      db.prepare("INSERT INTO network_addresses (asset_id, ruling_id, network, address) VALUES ('SCCF-0104', 'NET-1', 'Ethereum', '0xDESKADDRESS')"),
      db.prepare("INSERT INTO network_addresses (asset_id, ruling_id, network, address) VALUES ('SCCF-0104', 'NET-0', 'Base', '0xOTHERDRAFT')"),
    ]);
    const html = await (await desk("/desk/rulings/NET-1")).text();
    expect(html).toContain("0xDESKADDRESS");
    expect(html).not.toContain("0xOTHERDRAFT");
    expect(html).toContain("the protocol checks addresses on-chain");
  });
});

describe("what a redraft is compared with", () => {
  it("an open redraft that replaced another draft is compared with the published ruling", async () => {
    const r = (id: string, sup: string | null, created: string) =>
      db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, supersedes, created_at) VALUES (?, 'CMP-1', '1.0', 'Halal', 'H2', 'High', ?, ?)").bind(id, sup, created);
    await db.batch([
      db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('CMP-1', 'Compare Coin', 'CMP', 'FIAT')"),
      r("CP-pub", null, "2026-12-01T00:00:00Z"),
      db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES ('CP-pub', 'approved', 'Shariah Scholar', '2026-12-01T01:00:00Z')"),
      r("CP-d1", "CP-pub", "2026-12-02T00:00:00Z"),
      r("CP-d2", "CP-d1", "2026-12-03T00:00:00Z"),
      db.prepare("INSERT INTO ruling_checks (ruling_id, check_id, answer) VALUES ('CP-pub', 'FIAT-1', 'no'), ('CP-pub', 'FIAT-4', 'no')"),
      db.prepare("INSERT INTO ruling_checks (ruling_id, check_id, answer) VALUES ('CP-d1', 'FIAT-1', 'yes'), ('CP-d1', 'FIAT-4', 'no')"),
      db.prepare("INSERT INTO ruling_checks (ruling_id, check_id, answer) VALUES ('CP-d2', 'FIAT-1', 'yes'), ('CP-d2', 'FIAT-4', 'yes')"),
    ]);
    const html = await (await desk("/desk/rulings/CP-d2")).text();
    expect(html).toContain("Changes from the published ruling");
    expect(html).toContain("Published ruling:");
    const changes = html.slice(html.indexOf('id="changes"'), html.indexOf("</table>", html.indexOf('id="changes"')));
    expect(changes).toContain("FIAT-1");
    expect(changes).toContain("FIAT-4");
    // the replaced draft is no longer open: compared with the ruling it replaced
    const old = await (await desk("/desk/rulings/CP-d1")).text();
    expect(old).toContain("Changes since the earlier ruling");
  });
});

describe("question wording kept with each ruling", () => {
  it("shows the wording the ruling was decided under, even after the rulebook wording changes", async () => {
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO catalog_checks (id, version, position, section, type, question) VALUES ('WQ-1', '1.0', 9001, 'WQ', 'Status', 'Today''s wording of the question?')"),
      db.prepare("INSERT OR REPLACE INTO catalog_checks (id, version, position, section, type, question) VALUES ('WQ-2', '1.0', 9002, 'WQ', 'Status', 'Second question today?')"),
      db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('WQ-A', 'Wording Coin', 'WQC', 'UTIL')"),
      db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, deciding_check, deciding_question, created_at) VALUES ('WQ-R', 'WQ-A', '1.0', 'Halal', 'H1', 'WQ-1', 'The wording at the time?', '2026-12-01T00:00:00Z')"),
      db.prepare("INSERT INTO ruling_checks (ruling_id, check_id, answer, question) VALUES ('WQ-R', 'WQ-1', 'no', 'The wording at the time?')"),
      db.prepare("INSERT INTO ruling_checks (ruling_id, check_id, answer) VALUES ('WQ-R', 'WQ-2', 'no')"),
    ]);
    const html = await (await desk("/desk/rulings/WQ-R")).text();
    expect(html).toContain("The wording at the time?");
    expect(html).not.toContain("Today&#39;s wording of the question?");
    expect(html).not.toContain("Today's wording of the question?");
    // a row written before wording was kept shows today's wording, marked as such
    expect(html).toContain("Second question today?");
    expect(html).toContain("the wording at the time was not recorded");
  });
});

describe("engine status box on the To do tab", () => {
  it("asks for a first check, and Check now saves one and shows each problem on its own line", async () => {
    await db.prepare("DELETE FROM job_runs WHERE job = 'health'").run();
    let html = await (await desk("/desk/queue")).text();
    expect(html).toContain("Engine status: Needs a look");
    expect(html).toContain("No daily check has run yet");
    const res = await desk("/desk/health/check", { method: "POST" });
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/desk/queue");
    html = await (await desk("/desk/queue")).text();
    expect(html).toContain("Engine status: Something is wrong");
    expect(html).toMatch(/<li class="h-red"><span class="dot" aria-hidden="true"><\/span><b>Nightly job:<\/b>/);
    expect(html).not.toContain("No daily check has run yet");
  });

  it("Check now refuses a request from another site", async () => {
    const res = await desk("/desk/health/check", { method: "POST", headers: { Origin: "https://evil.example" } });
    expect(res.status).toBe(403);
  });
});

describe("the desk can send a test alert email", () => {
  it("shows a 'Send a test email' button and reports the result after sending", async () => {
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain('action="/desk/alert/test"');
    const res = await desk("/desk/alert/test", form({}));
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toMatch(/^\/desk\/queue\?alert=skipped/);
    const after = await (await desk("/desk/queue?alert=skipped")).text();
    expect(after).toContain("Test email not sent");
  });
});

describe("To do tables read from old to new", () => {
  it("shows the Old system column before the New result column, header and cells alike", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0997', 'Order Coin', 'ORD', 'NATIVE', 'Doubtful', 'D1')").run();
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES ('OR-1', 'SCCF-0997', '1.0', 'Halal', 'H1', 'High', 'First', 'NATIVE-5', '2026-12-17')`).run();
    const html = await (await desk("/desk/queue")).text();
    const head = html.slice(html.indexOf("<thead>"));
    expect(head.indexOf("Old system")).toBeLessThan(head.indexOf("New result"));
    const row = html.slice(html.indexOf("Order Coin (ORD)"));
    expect(row.indexOf("D1")).toBeLessThan(row.indexOf("H1"));
  });
});

describe("Network names report", () => {
  it("lists each stored network name with its swap chain, and other networks apart", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0996', 'Net Coin', 'NET', 'UTIL')").run();
    for (const [network, address] of [["BSC", "0x1"], ["Arbitrum Nova", "0x2"], ["Solana", "So1"]])
      await db.prepare("INSERT INTO network_addresses (asset_id, network, address) VALUES ('SCCF-0996', ?, ?)").bind(network, address).run();
    const res = await desk("/desk/networks");
    expect(res.status).toBe(200);
    const html = await res.text();
    const mapped = html.slice(html.indexOf("Names that map to a swap chain"), html.indexOf("Other networks"));
    const other = html.slice(html.indexOf("Other networks"));
    expect(mapped).toContain("BSC");
    expect(mapped).toContain("BNB Chain (56)");
    expect(other).toContain("Arbitrum Nova");
    expect(other).toContain("Solana");
    expect(mapped).not.toContain("Arbitrum Nova");
    expect(await (await desk("/desk/system")).text()).toContain('href="/desk/networks"');
  });
});

describe("Copies tab", () => {
  it("shows a waiting check with what the facts point to, and records the Scholar's decision", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0995', 'Copy Origin', 'COR', 'FIAT')").run();
    await db.prepare("INSERT INTO copies (id, original_asset_id, name, ticker, kind, created_at) VALUES ('SCCF-0995-C01', 'SCCF-0995', 'Bridged Origin', 'COR.e', 'bridged', '2026-12-17')").run();
    await db.prepare(`INSERT INTO copy_checks (id, copy_id, backing_held_by, backing_name, backing_verifiable, added_feature, chain_ids, addresses, summary, evidence, created_at)
      VALUES ('CK-1', 'SCCF-0995-C01', 'custodian', 'Some Exchange', 'yes', 'no', '[56]', '[{"chainId":56,"address":"0x3333333333333333333333333333333333333333"}]',
        'Held by an exchange.', '[{"text":"Docs","sourceUrl":"https://a.example","accessedAt":"2026-12-17"},{"text":"javascript","sourceUrl":"javascript:alert(1)","accessedAt":"2026-12-17"}]', '2026-12-17')`).run();
    const html = await (await desk("/desk/copies")).text();
    expect(html).toContain("Bridged Origin (COR.e)");
    expect(html).toContain("BNB Chain");
    expect(html).toContain("Your judgment");
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain("Approve all"); // a custodial copy is never in the bulk approval
    expect(html).toContain('href="/desk/copies"');
    expect((await desk("/desk/copies/CK-1/decide", form({ decision: "returned" }))).status).toBe(422);
    const res = await desk("/desk/copies/CK-1/decide", form({ decision: "inherits", note: "Proof of reserves is enough here" }));
    expect(res.status).toBe(303);
    const d = await db.prepare("SELECT decision, note, by_whom FROM copy_decisions WHERE check_id = 'CK-1'").first();
    expect(d).toEqual({ decision: "inherits", note: "Proof of reserves is enough here", by_whom: CFG.email });
    expect(await (await desk("/desk/copies")).text()).toContain("Same as the original");
  });
});

describe("Copies tab: links for older wrapped tokens", () => {
  it("shows a proposed link and records the Scholar's confirmation", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0884', 'Link Original', 'LOR', 'NATIVE'), ('SCCF-0883', 'Wrapped Link', 'WLOR', 'WRAP')").run();
    await db.prepare("INSERT INTO wrap_link_proposals (id, copy_asset_id, original_asset_id, has_feature, note, at) VALUES ('WLP-1', 'SCCF-0883', 'SCCF-0884', 0, 'Backed one-for-one.', '2026-12-17')").run();
    const html = await (await desk("/desk/copies")).text();
    expect(html).toContain("Wrapped Link (WLOR)");
    expect(html).toContain("copy of Link Original");
    expect((await desk("/desk/wrap-links/WLP-1/decide", form({ decision: "rejected" }))).status).toBe(422);
    expect((await desk("/desk/wrap-links/WLP-1/decide", form({ decision: "confirmed" }))).status).toBe(303);
    expect(await db.prepare("SELECT decision, by_whom FROM wrap_link_decisions WHERE proposal_id = 'WLP-1'").first()).toEqual({ decision: "confirmed", by_whom: CFG.email });
    expect(await (await desk("/desk/copies")).text()).not.toContain("Wrapped Link (WLOR)");
  });
});

describe("Withdrawing a token request", () => {
  it("shows a Withdraw button for each waiting request, and takes it off the AI Analyst's list", async () => {
    await db.prepare("INSERT INTO requests (id, type, text, at) VALUES ('RQ-W1', 'scholar-token', 'Wrapped Ether (WETH)', '2026-12-18T00:00:00Z')").run();
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain("Wrapped Ether (WETH)");
    expect(html).toContain('formaction="/desk/requests/RQ-W1/withdraw"');
    expect((await desk("/desk/requests/RQ-W1/withdraw", form({}))).status).toBe(303);
    expect(await db.prepare("SELECT status, result FROM requests WHERE id = 'RQ-W1'").first()).toEqual({ status: "done", result: "Withdrawn by the Scholar" });
    expect(await (await desk("/desk/queue")).text()).not.toContain("Wrapped Ether (WETH)");
    const queue = (await (await engine.request("/analyst/queue", { headers: { Authorization: "Bearer test-analyst-key" } }, env)).json()) as any;
    expect(queue.requests.map((r: any) => r.id)).not.toContain("RQ-W1");
    expect((await desk("/desk/requests/RQ-W1/withdraw", form({}))).status).toBe(422);
  });
});

describe("Token details on the ruling page", () => {
  it("shows the token's details and saves a correction with its note", async () => {
    await db.prepare("INSERT INTO assets (id, name, ticker, class, coingecko_id) VALUES ('SCCF-0882', 'Detail Coin', 'DTC', 'UTIL', 'detail-old')").run();
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('DTC-r', 'SCCF-0882', '1.0', 'Halal', 'H1', '2026-12-01T00:00:00Z')").run();
    const html = await (await desk("/desk/rulings/DTC-r")).text();
    expect(html).toContain("Token details");
    expect(html).toContain("detail-old");
    // Each box is named, since its current value hides any placeholder.
    for (const label of ["Name<input", "Ticker<input", "CoinGecko id <span", "CoinMarketCap id <span", "Note <span"]) expect(html).toContain(label);
    expect((await desk("/desk/assets/SCCF-0882/details", form({ name: "Detail Coin", ticker: "DTC", coingeckoId: "detail-new", cmcId: "" }))).status).toBe(422);
    const res = await desk("/desk/assets/SCCF-0882/details", form({ rulingId: "DTC-r", name: "Detail Coin", ticker: "DTC", coingeckoId: "detail-new", cmcId: "", note: "Contract migrated" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/desk/rulings/DTC-r#details");
    const after = await (await desk("/desk/rulings/DTC-r")).text();
    expect(after).toContain("detail-new");
    expect(after).toContain("Contract migrated");
  });
});

describe("the desk cannot be shown inside another website", () => {
  it("says so on every answer, refused ones included", async () => {
    for (const res of [await desk("/desk/inbox"), await desk("/desk/inbox", { jwt: null })]) {
      expect(res.headers.get("X-Frame-Options")).toBe("DENY");
      expect(res.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'none'");
    }
  });
});

describe("the Checker on the desk", () => {
  it("shows its finding, and a draft with a problem is left out of one-click approval", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0998', 'Faulty Coin', 'FTY', 'NATIVE', 'Halal', 'H1')").run();
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES ('CKD-1', 'SCCF-0998', '1.0', 'Halal', 'H1', 'High', 'First', 'NATIVE-5', '2026-12-19')`).run();
    // Not tested yet: listed with the Checker, nothing asked of him.
    const before = await (await desk("/desk/queue")).text();
    expect(before.slice(before.indexOf('id="testing"'))).toContain("Faulty Coin (FTY)");
    expect(before.slice(0, before.indexOf('id="testing"'))).not.toContain("Faulty Coin");
    await desk("/desk/approve-matching", form({}));
    expect(await isPublic(db, "CKD-1")).toBe(false);
    await db.prepare("INSERT INTO draft_checks (ruling_id, asset_id, verdict, summary, problems, opened, at) VALUES ('CKD-1', 'SCCF-0998', 'attention', 'Two sources disagree.', ?, '[]', '2026-12-20T01:00:00Z')")
      .bind(JSON.stringify([{ where: "NATIVE-2", problem: "The site and the docs disagree." }])).run();
    const html = await (await desk("/desk/queue")).text();
    expect(html).toContain("The Checker found a problem");
    expect(html).not.toMatch(/The button approves: [^<]*FTY/);
    await desk("/desk/approve-matching", form({}));
    expect(await isPublic(db, "CKD-1")).toBe(false);
    const page = await (await desk("/desk/rulings/CKD-1")).text();
    expect(page).toContain("Two sources disagree.");
    expect(page).toContain("The site and the docs disagree.");
  });
});

describe("the Inbox", () => {
  it("shows one decision at a time, only what the Checker has seen, and returns to the Inbox after each decision", async () => {
    await db.batch([
      db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('IB-1', 'Inbox Coin', 'IBX', 'UTIL'), ('IB-2', 'Hidden Coin', 'HID', 'UTIL')"),
      db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('IB-d1', 'IB-1', '1.0', 'Halal', 'H1', '2026-12-22'), ('CKD-ib2', 'IB-2', '1.0', 'Haram', 'R4', '2026-12-22')"),
      db.prepare("INSERT INTO public_fields (ruling_id, what, why, how, know) VALUES ('IB-d1', 'a utility token', 'It has a real use.', 'Use it freely.', NULL)"),
    ]);
    const html = await (await desk("/desk/inbox?item=d:IB-d1")).text();
    expect(html).toContain("Inbox Coin");
    expect(html).not.toContain("Hidden Coin"); // not checked yet: only counted
    expect(html).toContain("with the Checker");
    expect(html).toContain("What users will read");
    expect(html).toContain("It has a real use.");
    expect(html).toContain('action="/desk/rulings/IB-d1/approve"');
    expect(html).toContain('name="back" value="/desk/inbox"');
    const res = await desk("/desk/rulings/IB-d1/approve", form({ back: "/desk/inbox" }));
    expect(res.headers.get("Location")).toBe("/desk/inbox");
    expect(await isPublic(db, "IB-d1")).toBe(true);
    expect(await (await desk("/desk/inbox")).text()).not.toContain("/desk/inbox?item=d:IB-d1");
  });

  it("is the desk's front page", async () => {
    const res = await desk("/desk");
    expect(res.headers.get("Location")).toBe("/desk/inbox");
  });
});

describe("a question with finished answers on the desk", () => {
  it("is listed with the Checker until tested, replaces the token's draft on To do, and refuses a choice that is not shown", async () => {
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('SCCF-FIN', 'Finished Coin', 'FIN', 'GAME')").run();
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('FIN-d', 'SCCF-FIN', '1.0', 'Halal', 'H1', '2026-12-19')").run();
    await db.prepare("INSERT INTO questions (id, asset_id, question, context) VALUES ('FIN-q', 'SCCF-FIN', 'Is betting its core?', ?)").bind(JSON.stringify({ about: "A game.", facts: [], notFound: [] })).run();
    await db.prepare("INSERT INTO question_drafts (question_id, asset_id, body, options, at) VALUES ('FIN-q', 'SCCF-FIN', '{}', ?, '2026-12-20')")
      .bind(JSON.stringify([{ label: "A side feature", change: {}, status: "Halal", code: "H1", what: "a game token", why: "Betting is optional.", how: "Do not bet.", know: null, usageLine: "You may use it." }])).run();
    for (const p of ["/desk/queue", "/desk/questions"]) {
      const html = await (await desk(p)).text();
      expect(html).toContain("Finished Coin");
      expect(html).not.toContain("/desk/questions/FIN-q/choose");
      expect(html).not.toContain("/desk/rulings/FIN-d");
    }
    expect(await (await desk("/desk/rulings/FIN-d")).text()).toContain("is with the Checker");
    await db.prepare("INSERT INTO question_checks (question_id, asset_id, question, verdict, summary, problems, opened, at) VALUES ('FIN-q', 'SCCF-FIN', 'Is betting its core?', 'passed', 'Sources support it.', '[]', '[]', '2026-12-20')").run();
    for (const p of ["/desk/queue", "/desk/questions", "/desk/rulings/FIN-d"]) {
      const html = await (await desk(p)).text();
      expect(html).toContain("/desk/questions/FIN-q/choose");
      expect(html).toContain("Betting is optional.");
      expect(html).not.toContain('action="/desk/rulings/FIN-d/approve"');
    }
    for (const option of ["", "7", "x"]) expect((await desk("/desk/questions/FIN-q/choose", form({ option }))).status).toBe(422);
    await desk("/desk/questions/FIN-q/answer", form({ answer: "Check the app itself" }));
    expect(await db.prepare("SELECT applied FROM questions WHERE id = 'FIN-q'").first()).toEqual({ applied: 0 });
  });
});

describe("withdrawn and reopened tokens on the desk", () => {
  it("Tokens shows only what clients are served as the result; a reopened token is with the AI Analyst and listed on To do", async () => {
    for (const id of ["SCCF-0981", "SCCF-0982", "SCCF-0983"]) {
      await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'NATIVE')").bind(id, `Coin ${id}`, id.slice(-4)).run();
      await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', 'Halal', 'H1', '2026-12-01')").bind(`W-${id}`, id).run();
      await approve(db, `W-${id}`, "Shariah Scholar");
    }
    // Two rulings approved at the same moment (as happened with Grass) are shown once.
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('W-twin', 'SCCF-0983', '1.0', 'Halal', 'H1', '2026-12-01')").run();
    await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) SELECT 'W-twin', 'approved', by_whom, at FROM signatures WHERE ruling_id = 'W-SCCF-0983'").run();
    await desk("/desk/rulings/W-SCCF-0981/reopen", form({ note: "Contract replaced", action: "withdraw" }));
    await desk("/desk/rulings/W-SCCF-0982/reopen", form({ note: "Check the website again", action: "keep" }));
    const lib = await (await desk("/desk/tokens")).text();
    expect(lib).toMatch(/<tr data-status="" data-stage="analyst">(?:(?!<tr)[\s\S])*Coin SCCF-0981/);
    expect(lib).toMatch(/<tr data-status="Halal" data-stage="analyst">(?:(?!<tr)[\s\S])*Coin SCCF-0982/);
    expect(lib.split("Coin SCCF-0983").length).toBe(2);
    const todo = await (await desk("/desk/queue")).text();
    const sec = todo.slice(todo.indexOf("Returned or reopened, waiting for a new draft"));
    expect(sec).toContain("Coin SCCF-0981");
    expect(sec).toContain("Check the website again (still public meanwhile)");
  });
});

describe("one question per token", () => {
  it("two open questions on a token are shown as one, and one answer closes both", async () => {
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('SCCF-0971', 'Twice Asked', 'TWA', 'UTIL')").run();
    for (const [id, at] of [["Q-old", "2026-12-19T22:00:00Z"], ["Q-new", "2026-12-20T22:00:00Z"]])
      await db.prepare("INSERT INTO questions (id, asset_id, question, created_at) VALUES (?, 'SCCF-0971', ?, ?)").bind(id, `Wording ${id}`, at).run();
    for (const p of ["/desk/queue", "/desk/questions"]) {
      const html = await (await desk(p)).text();
      expect(html).toContain("/desk/questions/Q-new/answer");
      expect(html).not.toContain("/desk/questions/Q-old/answer");
    }
    await desk("/desk/questions/Q-new/answer", form({ answer: "Use UTIL" }));
    const { results } = await db.prepare("SELECT id, answer, applied FROM questions WHERE asset_id = 'SCCF-0971' ORDER BY id").all();
    expect(results).toEqual([{ id: "Q-new", answer: "Use UTIL", applied: 0 }, { id: "Q-old", answer: "Use UTIL", applied: 1 }]);
  });
});

describe("Tokens, the token's record and System", () => {
  const add = async (id: string, name: string) => {
    await db.prepare("INSERT INTO assets (id, name, ticker, class, coingecko_id) VALUES (?, ?, ?, 'UTIL', ?)").bind(id, name, name.slice(0, 3).toUpperCase(), name.toLowerCase()).run();
  };
  const draft = async (id: string, asset: string, at: string) =>
    db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, created_at) VALUES (?, ?, '1.0', 'Halal', 'H1', 'High', 'First', ?)").bind(id, asset, at).run();
  const stageOf = async (id: string) => {
    const row = (await (await desk("/desk/tokens")).text()).split("<tr ").find((r) => r.includes(`/desk/tokens/${id}"`))!;
    return { stage: /data-stage="(\w+)"/.exec(row)![1], status: /data-status="([^"]*)"/.exec(row)![1], row };
  };

  it("moves one token through its stages: AI Analyst, Checker, you, published, and back after a reopening", async () => {
    await add("SCCF-STG", "Stagecoin");
    expect((await stageOf("SCCF-STG")).stage).toBe("analyst");
    await draft("CKD-STG", "SCCF-STG", "2026-12-20T22:00:00Z");
    expect((await stageOf("SCCF-STG")).stage).toBe("checker");
    await db.prepare("INSERT INTO draft_checks (ruling_id, asset_id, verdict, summary, problems, opened, at) VALUES ('CKD-STG', 'SCCF-STG', 'passed', 'Sources support it.', '[]', '[]', '2026-12-21T00:41:00Z')").run();
    const mine = await stageOf("SCCF-STG");
    expect(mine.stage).toBe("you");
    expect(mine.row).toContain("/desk/inbox?item=d%3ACKD-STG");
    expect((await (await desk("/desk/inbox?item=d%3ACKD-STG")).text())).toContain("Stagecoin");
    await approve(db, "CKD-STG", "Shariah Scholar");
    expect(await stageOf("SCCF-STG")).toMatchObject({ stage: "published", status: "Halal" });
    const back = await desk("/desk/rulings/CKD-STG/reopen", form({ note: "Look at the fees again", action: "keep", back: "/desk/tokens/SCCF-STG" }));
    expect(back.headers.get("Location")).toBe("/desk/tokens/SCCF-STG");
    expect(await stageOf("SCCF-STG")).toMatchObject({ stage: "analyst", status: "Halal" });
    const page = await (await desk("/desk/tokens/SCCF-STG")).text();
    const order = ["Reopened by you", "Published", "Passed by the Checker", "New draft by the AI Analyst"].map((t) => page.indexOf(`<b>${t}</b>`));
    expect(order.every((n) => n > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(page).toContain("Look at the fees again");
  });

  it("a question waits for the Scholar and says so on the list", async () => {
    await add("SCCF-ASK", "Askcoin");
    await db.prepare("INSERT INTO questions (id, asset_id, question, created_at) VALUES ('ASK-q', 'SCCF-ASK', 'Is it a share?', '2026-12-21T22:00:00Z')").run();
    const r = await stageOf("SCCF-ASK");
    expect(r.stage).toBe("you");
    expect(r.row).toContain("/desk/inbox?item=q%3AASK-q");
  });

  it("the CoinGecko id is corrected on the token's record, with no new review", async () => {
    const res = await desk("/desk/assets/SCCF-ASK/details", form({ name: "Askcoin", ticker: "ASK", coingeckoId: "ask-coin", cmcId: "", note: "Wrong page", back: "/desk/tokens/SCCF-ASK#details" }));
    expect(res.headers.get("Location")).toBe("/desk/tokens/SCCF-ASK#details");
    const page = await (await desk("/desk/tokens/SCCF-ASK")).text();
    expect(page).toContain("ask-coin");
    expect(page).toContain("Wrong page");
  });

  it("an unknown token is not found", async () => expect((await desk("/desk/tokens/SCCF-NONE")).status).toBe(404));

  it("a rule change waits in the Inbox and is decided there", async () => {
    await db.prepare("INSERT INTO rule_proposals (id, title, proposed, reason) VALUES ('rp-inbox', 'Clearer wording', 'The new line', 'It was unclear')").run();
    const html = await (await desk("/desk/inbox?item=r%3Arp-inbox")).text();
    expect(html).toContain("The new line");
    const res = await desk("/desk/rules/rp-inbox/decide", form({ decision: "approved", back: "/desk/inbox" }));
    expect(res.headers.get("Location")).toBe("/desk/inbox");
    expect(await (await desk("/desk/inbox")).text()).not.toContain("Clearer wording");
  });

  it("the Inbox always opens an item at its top", async () => {
    expect(await (await desk("/desk/inbox")).text()).toContain("location.pathname === '/desk/inbox'");
  });

  it("System shows the health, the night's runs, and Check now returns there", async () => {
    const res = await desk("/desk/health/check", form({ back: "/desk/system" }));
    expect(res.headers.get("Location")).toBe("/desk/system");
    const html = await (await desk("/desk/system")).text();
    for (const t of ["AI Analyst", "Checker", "Nightly job", "Backup", "Check now", "Send a test email", "API keys"]) expect(html).toContain(t);
  });
});

describe("a draft that needs the Scholar's judgment", () => {
  it("is never part of the one-press group approval", async () => {
    for (const [id, serious] of [["OS-1", false], ["OS-2", true]] as const) {
      await db.prepare("INSERT INTO assets (id, name, ticker, class, old_status, old_code) VALUES (?, ?, ?, 'UTIL', 'Halal', 'H1')").bind(id, `Other ${id}`, id).run();
      await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, created_at, briefing) VALUES (?, ?, '1.0', 'Halal', 'H1', 'High', 'First', '2026-12-23', ?)`)
        .bind(`R-${id}`, id, JSON.stringify({ otherSide: { point: "x", serious } })).run();
    }
    expect((await desk("/desk/approve-matching", form({ back: "/desk/inbox" }))).status).toBe(303);
    expect(await isPublic(db, "R-OS-1")).toBe(true);
    expect(await isPublic(db, "R-OS-2")).toBe(false);
  });
});

describe("a draft with the same result that changes a published fact", () => {
  it("shows the change first and is never part of the one-press group approval", async () => {
    await db.prepare("INSERT INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('CF-1', 'Changed Facts', 'CFT', 'UTIL', 'Halal', 'H1')").run();
    for (const [id, at] of [["CF-a", "2026-12-01"], ["CF-b", "2026-12-24"]])
      await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, created_at) VALUES (?, 'CF-1', '1.0', 'Halal', 'H1', 'High', 'Re-review', ?)").bind(id, at).run();
    await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES ('CF-a', 'approved', 'Shariah Scholar', '2026-12-02')").run();
    for (const [id, x] of [["CF-a", "a"], ["CF-b", "b"]])
      await db.prepare("INSERT INTO network_addresses (asset_id, ruling_id, network, address) VALUES ('CF-1', ?, 'Ethereum', ?)").bind(id, `0x${x.repeat(40)}`).run();
    const inbox = await (await desk("/desk/inbox?item=d%3ACF-b")).text();
    expect(inbox).toContain("This draft changes facts that clients already have");
    expect(inbox).toContain(`New address on Ethereum: 0x${"b".repeat(40)}`);
    expect(await (await desk("/desk/rulings/CF-b")).text()).toContain("This draft changes facts that clients already have");
    expect(await (await desk("/desk/queue")).text()).not.toMatch(/The button approves: [^<]*CFT/);
    await desk("/desk/approve-matching", form({ back: "/desk/inbox" }));
    expect(await isPublic(db, "CF-b")).toBe(false);
  });
});
