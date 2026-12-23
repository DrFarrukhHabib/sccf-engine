import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { app } from "../src/index";
import { importCatalog } from "../src/catalog/load";
import { isPublic } from "../src/review/approve";
import { fetchInfo, fetchListings } from "../src/market/cmc";

const db = env.DB;
const auth = { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" };
const call = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...auth, ...(init.headers ?? {}) } }, env);
const rawPost = (path: string, body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) });
const SAMPLE_BRIEFING = {
  project: "The project runs a payments network that lets people send digital dollars between countries.",
  token: "USD Coin is the network's dollar coin; each coin is backed by cash and short-term reserves held by the issuer.",
  findings: ["The token pays its holders no interest.", "The issuer keeps the interest earned on its reserves."],
  uncertain: [],
  otherSide: { point: "The project could change its terms later, which would then call for another ruling.", serious: false },
  reasoning: "No check in the stablecoin table found interest reaching holders, so the table's last line gives Halal with the spot-exchange condition.",
};
/** Sample drafts get a cited source for every answer, as the quality floor requires, and a briefing. */
const sourced = (b: any) => {
  const answers = { ...(b.answers ?? {}) };
  for (const r of b.rewards ?? []) Object.assign(answers, r.answers);
  if (b.feature) Object.assign(answers, b.feature.answers);
  const evidence = { ...(b.evidence ?? {}) };
  for (const id of Object.keys(answers))
    if (!evidence[id]) evidence[id] = { evidence: `Checked for ${id}`, sourceUrl: `https://example.org/${id}`, accessedAt: "2026-11-25" };
  return { ...b, evidence, briefing: b.briefing === undefined ? SAMPLE_BRIEFING : b.briefing,
    networks: b.networks === undefined ? [{ network: "Ethereum", address: "0x0000000000000000000000000000000000000001" }] : b.networks };
};
/** The default briefing names the draft's own token, as the engine requires. */
const post = async (path: string, body: any) => {
  if (path !== "/analyst/drafts") return rawPost(path, body);
  const a = await db.prepare("SELECT name FROM assets WHERE id = ?").bind(body.assetId ?? "").first<{ name: string }>();
  const own = body.briefing === undefined && a && a.name !== "USD Coin" ? { ...SAMPLE_BRIEFING, token: `${a.name} is the token of the network.` } : body.briefing;
  return rawPost(path, sourced({ ...body, briefing: own }));
};

const ZERO_OK = { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no" } as const;
const ZERO_WRAP = { "ZERO-1": "yes", "ZERO-2": "yes", "ZERO-3": "no", "ZERO-4": "no" } as const;

const usdcDraft = {
  assetId: "SCCF-0104", section: "FIAT", confidence: "High",
  answers: { ...ZERO_OK, "FIAT-1": "no", "FIAT-2": "no", "FIAT-3": "no", "FIAT-3B": "no", "FIAT-4": "no" },
  evidence: { "FIAT-1": { evidence: "Circle keeps reserve income", sourceUrl: "https://www.circle.com/transparency", accessedAt: "2026-11-25" } },
  rewards: [{ section: "REWARD", answers: { "REWARD-1": "no", "REWARD-2": "yes", "REWARD-3": "no" } }],
  publicFields: { what: "a dollar stablecoin backed by reserves", why: "It pays its holders nothing.", how: "Exchange it on the spot.", know: "No concerns found." },
};

beforeAll(async () => {
  await importCatalog(db, fixture as any);
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO assets (id, cmc_id, name, ticker, class) VALUES ('SCCF-0104', '3408', 'USD Coin', 'USDC', 'FIAT')"),
    db.prepare("INSERT OR IGNORE INTO assets (id, cmc_id, name, ticker, class) VALUES ('SCCF-0200', '74', 'Dogecoin', 'DOGE', 'MEME')"),
    db.prepare("INSERT OR IGNORE INTO assets (id, cmc_id, name, ticker, class) VALUES ('SCCF-0201', '1027', 'Ethereum', 'ETH', 'NATIVE')"),
    db.prepare("INSERT OR IGNORE INTO assets (id, cmc_id, name, ticker, class) VALUES ('SCCF-0202', '7083', 'Uniswap', 'UNI', 'EXCH')"),
    db.prepare("INSERT OR IGNORE INTO assets (id, cmc_id, name, ticker, class) VALUES ('SCCF-0203', '5426', 'Solana', 'SOL', 'NATIVE')"),
  ]);
});

describe("analyst door", () => {
  it("a wrong or missing key gives 401", async () => {
    expect((await app.request("/analyst/queue", { headers: { Authorization: "Bearer wrong" } }, env)).status).toBe(401);
    expect((await app.request("/analyst/queue", {}, env)).status).toBe(401);
  });

  it("stores a draft that is not public, with its checks and public card", async () => {
    const res = await post("/analyst/drafts", usdcDraft);
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ status: "Halal", code: "H2", decidingCheckId: "FIAT-6", sendToScholar: false });
    expect(await isPublic(db, body.rulingId)).toBe(false);
    const checks = await db.prepare("SELECT check_id, answer, source_url FROM ruling_checks WHERE ruling_id = ? ORDER BY check_id").bind(body.rulingId).all();
    expect(checks.results).toContainEqual({ check_id: "FIAT-1", answer: "no", source_url: "https://www.circle.com/transparency" });
    expect(checks.results).toContainEqual({ check_id: "REWARD-2", answer: "yes", source_url: "https://example.org/REWARD-2" });
    const pub = await db.prepare("SELECT card_json FROM public_fields WHERE ruling_id = ?").bind(body.rulingId).first<{ card_json: string }>();
    expect(JSON.parse(pub!.card_json).tiles[3].result).toBe("Concern");
  });

  it("quality floor: refuses a draft whose 'yes' answer cites no source", async () => {
    const b = sourced(usdcDraft);
    delete b.evidence["ZERO-1"];
    const res = await rawPost("/analyst/drafts", b);
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).error).toMatch(/ZERO-1/);
  });

  it("quality floor: refuses a draft resting on fewer than two web sources, or a web source without an access date", async () => {
    const one = { ...usdcDraft, briefing: SAMPLE_BRIEFING, evidence: { "ZERO-1": { evidence: "Site", sourceUrl: "https://www.circle.com/usdc", accessedAt: "2026-11-25" },
      "REWARD-2": { evidence: "Same site", sourceUrl: "https://www.circle.com/usdc", accessedAt: "2026-11-25" } } };
    const r1 = await rawPost("/analyst/drafts", one);
    expect(r1.status).toBe(422);
    expect(((await r1.json()) as any).error).toMatch(/two/);
    const b = sourced(usdcDraft);
    b.evidence["ZERO-1"] = { evidence: "Site", sourceUrl: "https://www.circle.com/usdc" };
    const r2 = await rawPost("/analyst/drafts", b);
    expect(r2.status).toBe(422);
    expect(((await r2.json()) as any).error).toMatch(/access date/);
  });

  it("quality floor: the Scholar's answered question counts as the source for a 'yes'", async () => {
    await db.prepare("INSERT OR IGNORE INTO questions (id, asset_id, question, answer, answered_at) VALUES ('Q-src', 'SCCF-0104', 'Reward?', 'Not halal', '2026-11-24')").run();
    const ok = sourced(usdcDraft);
    ok.evidence["REWARD-2"] = { evidence: "The Scholar's answer", sourceUrl: "scholar-answer:Q-src" };
    expect((await rawPost("/analyst/drafts", ok)).status).toBe(201);
    const bad = sourced(usdcDraft);
    bad.evidence["REWARD-2"] = { evidence: "No such answer", sourceUrl: "scholar-answer:Q-nope" };
    expect((await rawPost("/analyst/drafts", bad)).status).toBe(422);
  });

  it("standard record: a draft must give what it is, why, and how to use it", async () => {
    const res = await post("/analyst/drafts", { ...usdcDraft, publicFields: { what: "a dollar stablecoin backed by reserves" } });
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).error).toMatch(/why/);
  });

  it("records the token's networks and contract addresses with the draft that gave them, once each", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0211', 'Net Coin', 'NET', 'FIAT')").run();
    const networks = [{ network: "Ethereum", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" }, { network: "Solana", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }];
    const first = (await (await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0211", networks: [...networks, networks[0]] })).json()) as any;
    const second = (await (await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0211", networks })).json()) as any;
    for (const { rulingId } of [first, second]) {
      const rows = await db.prepare("SELECT network, address FROM network_addresses WHERE ruling_id = ? ORDER BY network").bind(rulingId).all();
      expect(rows.results).toEqual(networks);
    }
    expect((await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0211", networks: [{ network: "", address: "x" }] })).status).toBe(422);
  });

  it("accepts only an https address as the ruling report link", async () => {
    for (const cardUrl of ["javascript:alert(document.domain)", "data:text/html,<script>x</script>", "http://example.org/report"]) {
      const res = await post("/analyst/drafts", { ...usdcDraft, cardUrl });
      expect(res.status).toBe(422);
      expect(((await res.json()) as any).error).toMatch(/cardUrl/);
    }
    expect((await post("/analyst/drafts", { ...usdcDraft, cardUrl: "https://drive.google.com/file/d/abc" })).status).toBe(201);
  });

  it("keeps the exact question wording each answer was given to, and the deciding question", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0212', 'Wording Coin', 'WRD', 'FIAT')").run();
    const { rulingId } = (await (await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0212" })).json()) as any;
    const fiat1 = (fixture as any).checks.find((c: any) => c.id === "FIAT-1").question;
    const row = await db.prepare("SELECT question FROM ruling_checks WHERE ruling_id = ? AND check_id = 'FIAT-1'").bind(rulingId).first<{ question: string }>();
    expect(row!.question).toBe(fiat1);
    const r = await db.prepare("SELECT deciding_check, deciding_question FROM rulings WHERE id = ?").bind(rulingId).first<any>();
    expect(r.deciding_question).toBe((fixture as any).checks.find((c: any) => c.id === r.deciding_check).question);
  });

  it("refuses a draft whose public text leaks", async () => {
    const res = await post("/analyst/drafts", { ...usdcDraft, publicFields: { ...usdcDraft.publicFields, why: "It is H2 under SCCF v2." } });
    expect(res.status).toBe(422);
  });

  it("refuses a draft that routes to another table", async () => {
    const res = await post("/analyst/drafts", { ...usdcDraft, answers: { ...ZERO_OK, "FIAT-1": "no", "FIAT-2": "yes" } });
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).error).toMatch(/CRYPTO/);
  });

  it("no analyst route can create a signature", async () => {
    const before = (await db.prepare("SELECT COUNT(*) AS n FROM signatures").first<{ n: number }>())!.n;
    const draft = (await (await post("/analyst/drafts", usdcDraft)).json()) as any;
    await post("/analyst/events", { assetId: "SCCF-0104", rulingId: draft.rulingId, type: "Trigger", detail: "Reserve report published" });
    expect((await post("/analyst/events", { assetId: "SCCF-0104", rulingId: draft.rulingId, type: "Approval" })).status).toBe(422);
    expect((await post("/analyst/signatures", { rulingId: draft.rulingId })).status).toBe(404);
    expect((await post(`/analyst/drafts/${draft.rulingId}/approve`, {})).status).toBe(404);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM signatures").first<{ n: number }>())!.n).toBe(before);
  });

  const goodQuestion = {
    assetId: "SCCF-0200", question: "Is DOGE still mainly speculative?",
    about: "DOGE is the coin of the Dogecoin chain, which began as a joke.",
    facts: [{ text: "Most trading volume is on exchanges.", source: "https://example.com/a" }],
    notFound: ["Any merchant-use figures"], noRuling: "A general point, asked before the review.",
    options: ["Yes: Doubtful D3", "No: Halal H1"],
    rule: { checkId: "MEME-1", explanation: "The rulebook treats a coin that began as a joke by what it is used for now." },
    places: [{ label: "Official website", url: "https://dogecoin.com", lookFor: "The page on where the coin is accepted." }],
  };

  it("stores a structured question for the Scholar", async () => {
    const res = await post("/analyst/questions", goodQuestion);
    expect(res.status).toBe(201);
    const q = await db.prepare("SELECT question, context, options_json FROM questions WHERE asset_id = 'SCCF-0200'").first<any>();
    expect(q.question).toBe("Is DOGE still mainly speculative?");
    expect(JSON.parse(q.context)).toEqual({ about: goodQuestion.about, facts: goodQuestion.facts, notFound: goodQuestion.notFound,
      rule: { ...goodQuestion.rule, wording: fixture.checks.find((x: any) => x.id === "MEME-1")!.question }, places: goodQuestion.places });
    expect(q.options_json).toBe('["Yes: Doubtful D3","No: Halal H1"]');
  });

  it("refuses a question that is too long, or has no plain description or facts", async () => {
    const long = await post("/analyst/questions", { ...goodQuestion, question: "x".repeat(301) });
    expect(long.status).toBe(422);
    expect(((await long.json()) as any).error).toMatch(/300/);
    expect((await post("/analyst/questions", { ...goodQuestion, about: "" })).status).toBe(422);
    expect((await post("/analyst/questions", { ...goodQuestion, facts: [] })).status).toBe(422);
    expect((await post("/analyst/questions", { ...goodQuestion, options: ["Only one"] })).status).toBe(422);
  });

  it("refuses a question without its rule, places to check, a page for every fact, or in codes", async () => {
    for (const [over, msg] of [
      [{ rule: undefined }, /rule is required/],
      [{ rule: { ...goodQuestion.rule, checkId: "MEME-99" } }, /not a question in the rulebook/],
      [{ places: [] }, /places is required/],
      [{ places: [{ label: "Site", url: "dogecoin.com", lookFor: "The page on where the coin is accepted." }] }, /places is required/],
      [{ facts: [{ text: "DOGE is traded." }] }, /Every fact needs its `source`/],
      [{ question: "Is DOGE Doubtful (D3)?" }, /plain words, without rulebook codes \(D3\)/],
    ] as const) {
      const res = await post("/analyst/questions", { ...goodQuestion, ...over });
      expect(res.status).toBe(422);
      expect(((await res.json()) as any).error).toMatch(msg);
    }
  });

  it("every draft carries a plain-language briefing for the Scholar, stored with the draft", async () => {
    const none = await post("/analyst/drafts", { ...usdcDraft, briefing: null });
    expect(none.status).toBe(422);
    expect(((await none.json()) as any).error).toMatch(/briefing/);
    // The strongest point the other way is required, with whether it is serious.
    for (const otherSide of [undefined, { point: "None.", serious: false }, { point: SAMPLE_BRIEFING.otherSide.point }]) {
      const res = await post("/analyst/drafts", { ...usdcDraft, briefing: { ...SAMPLE_BRIEFING, otherSide } });
      expect(res.status).toBe(422);
      expect(((await res.json()) as any).error).toMatch(/otherSide/);
    }
    const thin = await post("/analyst/drafts", { ...usdcDraft, briefing: { ...SAMPLE_BRIEFING, findings: ["Only one."] } });
    expect(thin.status).toBe(422);
    const ok = await post("/analyst/drafts", usdcDraft);
    expect(ok.status).toBe(201);
    const { rulingId } = (await ok.json()) as any;
    const row = await db.prepare("SELECT briefing FROM rulings WHERE id = ?").bind(rulingId).first<{ briefing: string }>();
    expect(JSON.parse(row!.briefing)).toEqual(SAMPLE_BRIEFING);
  });

  it("refuses public text that talks about the review process instead of the token", async () => {
    for (const why of ["The facts are unclear, so the ruling waits on a Shariah Scholar's review.", "Avoid it until the review is complete."]) {
      const res = await post("/analyst/drafts", { ...usdcDraft, publicFields: { ...usdcDraft.publicFields, why } });
      expect(res.status).toBe(422);
      expect(((await res.json()) as any).error).toMatch(/review process/);
    }
  });

  it("refuses networks or rewards sent as something other than a list, with a clear message", async () => {
    const net = await rawPost("/analyst/drafts", { ...sourced(usdcDraft), networks: { network: "Ethereum", address: "0xabc" } });
    expect(net.status).toBe(422);
    expect(((await net.json()) as any).error).toMatch(/networks must be a list/);
    const rew = await rawPost("/analyst/drafts", { ...sourced(usdcDraft), rewards: { section: "REWARD", answers: {} } });
    expect(rew.status).toBe(422);
    expect(((await rew.json()) as any).error).toMatch(/rewards must be a list/);
  });

  it("refuses a draft without the ZERO answers", async () => {
    const { "ZERO-3": _drop, ...partial } = usdcDraft.answers;
    const res = await post("/analyst/drafts", { ...usdcDraft, answers: partial });
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).error).toMatch(/ZERO-3/);
  });

  it("a pure-hype token stops at ZERO-3: Haram R7, whatever its class table says", async () => {
    const res = await post("/analyst/drafts", { ...usdcDraft, answers: { ...usdcDraft.answers, "ZERO-3": "yes" } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect([body.status, body.code, body.decidingCheckId]).toEqual(["Haram", "R7", "ZERO-3"]);
  });

  it("an unidentified token stops at ZERO-1: Doubtful D1", async () => {
    const res = await post("/analyst/drafts", { ...usdcDraft, answers: { ...usdcDraft.answers, "ZERO-1": "not_found" } });
    const body = (await res.json()) as any;
    expect([body.status, body.code, body.decidingCheckId]).toEqual(["Doubtful", "D1", "ZERO-1"]);
  });

  it("a bridged copy must be submitted through WRAP", async () => {
    const res = await post("/analyst/drafts", { ...usdcDraft, answers: { ...usdcDraft.answers, "ZERO-2": "yes" } });
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).error).toMatch(/WRAP/);
  });

  it("serves the live catalog so the analyst can read each section's checks", async () => {
    const all = (await (await call("/analyst/catalog")).json()) as any;
    expect(all.version).toBe("1.0");
    const liveFiat = (fixture as any).checks
      .filter((c: any) => c.id.startsWith("FIAT-") && !/^(Dropped|Replaced)/.test(c.type ?? ""))
      .map((c: any) => c.id);
    expect(all.sections.FIAT.map((c: any) => c.id)).toEqual(liveFiat);
    expect(all.sections.FIAT.map((c: any) => c.id)).toContain("FIAT-6");
    expect(Object.keys(all.sections.FIAT[0]).sort()).toEqual(["id", "ifNotFound", "ifYes", "judgment", "question", "type"]);
    const some = (await (await call("/analyst/catalog?section=ZERO,FIAT")).json()) as any;
    expect(Object.keys(some.sections).sort()).toEqual(["FIAT", "ZERO"]);
    expect((await app.request("/analyst/catalog", {}, env)).status).toBe(401);
  });

  it("the analyst reads answered questions and marks them applied", async () => {
    await db.prepare("INSERT OR IGNORE INTO questions (id, asset_id, question, answer, answered_at) VALUES ('Q-A', 'SCCF-0104', 'Class?', 'UTIL', '2026-11-24')").run();
    await db.prepare("INSERT OR IGNORE INTO questions (id, asset_id, question) VALUES ('Q-B', 'SCCF-0104', 'Open one')").run();
    const before = (await (await call("/analyst/answers")).json()) as any[];
    expect(before.map((q) => q.id)).toContain("Q-A");
    expect(before.map((q) => q.id)).not.toContain("Q-B");
    expect((await post("/analyst/questions/Q-A/applied", {})).status).toBe(200);
    const after = (await (await call("/analyst/answers")).json()) as any[];
    expect(after.map((q) => q.id)).not.toContain("Q-A");
  });

  it("each answer carries the token's latest ruling, so a redraft can name what it replaces", async () => {
    await db.prepare("INSERT OR IGNORE INTO questions (id, asset_id, question, answer, answered_at) VALUES ('Q-L', 'SCCF-0104', 'Again?', 'Yes', '2026-11-25')").run();
    const latest = await db.prepare("SELECT id FROM rulings WHERE asset_id = 'SCCF-0104' ORDER BY created_at DESC, rowid DESC LIMIT 1").first<{ id: string }>();
    const ans = ((await (await call("/analyst/answers")).json()) as any[]).find((q) => q.id === "Q-L");
    expect(ans.latestRulingId).toBe(latest!.id);
  });

  it("a redraft that names nothing is linked to the token's open draft, and stays a First review while nothing is approved", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0210', 'Redraft Coin', 'RDC', 'FIAT')").run();
    const first = (await (await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0210" })).json()) as any;
    const second = (await (await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0210" })).json()) as any;
    const row = await db.prepare("SELECT supersedes, review_type FROM rulings WHERE id = ?").bind(second.rulingId).first();
    expect(row).toEqual({ supersedes: first.rulingId, review_type: "First" });
  });

  it("lists open requests", async () => {
    await db.prepare("INSERT OR IGNORE INTO requests (id, type, at) VALUES ('req-1', 'next-batch', '2026-11-19')").run();
    await db.prepare("INSERT OR IGNORE INTO requests (id, type, at, status) VALUES ('req-2', 'run', '2026-11-18', 'done')").run();
    const body = (await (await call("/analyst/requests")).json()) as any[];
    expect(body.map((r) => r.id)).toEqual(["req-1"]);
  });

  it("with no market ranks yet, the queue falls back to register order", async () => {
    // A token whose question still waits for the Scholar is not offered again; once he answers, it is.
    const before = (await (await call("/analyst/queue")).json()) as any;
    expect(before.firstReviews.map((a: any) => a.id)).not.toContain("SCCF-0200");
    await db.prepare("UPDATE questions SET answer = 'x', answered_at = '2026-11-01', applied = 1 WHERE answer IS NULL AND asset_id = 'SCCF-0200'").run();
    const body = (await (await call("/analyst/queue")).json()) as any;
    expect(body.firstReviews.map((a: any) => a.id)).toEqual(["SCCF-0200", "SCCF-0201", "SCCF-0202", "SCCF-0203"]);
  });

  it("the queue puts the highest market cap first, matching by CoinMarketCap id (a ticker clash with another id does not count)", async () => {
    await post("/analyst/snapshot", {
      listings: [
        { id: 1027, symbol: "ETH", name: "Ethereum", cmc_rank: 2 },
        { id: 99999, symbol: "UNI", name: "Unrelated Uni", cmc_rank: 3 },
        { id: 5426, symbol: "SOL", name: "Solana", cmc_rank: 5 },
        { id: 74, symbol: "DOGE", name: "Dogecoin", cmc_rank: 9 },
      ],
    });
    const body = (await (await call("/analyst/queue")).json()) as any;
    expect(body.firstReviews.map((a: any) => a.id)).toEqual(["SCCF-0201", "SCCF-0203", "SCCF-0200", "SCCF-0202"]);
  });

  it("after a snapshot, unlisted assets are queued in rank order", async () => {
    const res = await post("/analyst/snapshot", {
      listings: [
        { id: 1, symbol: "BTC", name: "Bitcoin", cmc_rank: 1 },
        { id: 1027, symbol: "ETH", name: "Ethereum", cmc_rank: 2 },
        { id: 52, symbol: "XRP", name: "XRP", cmc_rank: 4 },
        { id: 825, symbol: "USDT", name: "Tether", cmc_rank: 3 },
      ],
    });
    expect(res.status).toBe(201);
    const body = (await (await call("/analyst/queue")).json()) as any;
    expect(body.unlisted.map((a: any) => a.symbol)).toEqual(["BTC", "USDT", "XRP"]);
  });

  it("lists re-reviews due within 30 days", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, next_review) VALUES ('SCCF-0300', 'Due Soon', 'DUE', 'UTIL', date('now', '+10 days'))").run();
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, next_review) VALUES ('SCCF-0301', 'Later', 'LATE', 'UTIL', date('now', '+90 days'))").run();
    const body = (await (await call("/analyst/queue")).json()) as any;
    expect(body.reReviews.map((a: any) => a.id)).toEqual(["SCCF-0300"]);
  });

  it("leaves out a due re-review whose draft is already waiting on the desk", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, next_review) VALUES ('SCCF-0302', 'Drafted', 'DRF', 'UTIL', date('now', '+5 days'))").run();
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('RR-0302', 'SCCF-0302', '1.0', 'Halal', 'H1', '2026-12-09T00:00:00Z')").run();
    let ids = ((await (await call("/analyst/queue")).json()) as any).reReviews.map((a: any) => a.id);
    expect(ids).not.toContain("SCCF-0302");
    // once the draft is returned, the token is due again
    await db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES ('SCCF-0302', 'RR-0302', 'Return', '2026-12-09T01:00:00Z', 'fix')").run();
    ids = ((await (await call("/analyst/queue")).json()) as any).reReviews.map((a: any) => a.id);
    expect(ids).toContain("SCCF-0302");
  });
  it("registers a new asset from the market list with the next SCCF id", async () => {
    const res = await post("/analyst/assets", { cmcId: "52", name: "XRP", ticker: "XRP", class: "NATIVE", coingeckoId: "ripple" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.id).toMatch(/^SCCF-\d{4}$/);
    const max = await db.prepare("SELECT MAX(id) AS m FROM assets WHERE id != ?").bind(body.id).first<{ m: string }>();
    expect(Number(body.id.slice(5))).toBe(Number(max!.m.slice(5)) + 1);
    expect((await post("/analyst/assets", { cmcId: "52", name: "XRP", ticker: "XRP", class: "NATIVE" })).status).toBe(409);
    expect((await post("/analyst/assets", { name: "No class", ticker: "NC" })).status).toBe(422);
    expect((await post("/analyst/assets", { name: "Bad", ticker: "BAD", class: "NOPE" })).status).toBe(422);
  });

  it("with a frozen wave, the queue follows the wave's ranks, lists its unregistered tokens, and puts top-100 newcomers in the fast lane", async () => {
    await db.batch([
      db.prepare("INSERT INTO waves (id, frozen_at, size, snapshot_at) VALUES (1, '2026-11-24T10:00:00Z', 3, '2026-11-24T03:17:00Z')"),
      db.prepare("INSERT INTO wave_items (wave, rank, cmc_id, symbol, name) VALUES (1, 2, '1027', 'ETH', 'Ethereum')"),
      db.prepare("INSERT INTO wave_items (wave, rank, cmc_id, symbol, name) VALUES (1, 5, '777', 'NTK', 'Newtoken')"),
      db.prepare("INSERT INTO wave_items (wave, rank, cmc_id, symbol, name) VALUES (1, 9, '74', 'DOGE', 'Dogecoin')"),
    ]);
    const nights = [1, 2, 3, 4, 5, 6, 7].map((d) => `2099-01-0${d}T03:17:00Z`);
    await db.batch(nights.flatMap((at, i) => [
      db.prepare("INSERT INTO market_snapshots (taken_at, cmc_id, symbol, name, rank) VALUES (?, '1027', 'ETH', 'Ethereum', 2)").bind(at),
      db.prepare("INSERT INTO market_snapshots (taken_at, cmc_id, symbol, name, rank) VALUES (?, '888', 'HOT', 'Hot Coin', 50)").bind(at),
      db.prepare("INSERT INTO market_snapshots (taken_at, cmc_id, symbol, name, rank) VALUES (?, '999', 'LATE', 'Late Coin', 150)").bind(at),
      ...(i === 6 ? [db.prepare("INSERT INTO market_snapshots (taken_at, cmc_id, symbol, name, rank) VALUES (?, '4242', 'BLIP', 'Blip', 40)").bind(at)] : []),
    ]));
    const q = (await (await call("/analyst/queue")).json()) as any;
    expect(q.firstReviews.slice(0, 2).map((a: any) => a.id)).toEqual(["SCCF-0201", "SCCF-0200"]);
    expect(q.unlisted.map((a: any) => a.symbol)).toEqual(["NTK"]);
    expect(q.fastLane.map((a: any) => a.symbol)).toEqual(["HOT"]);
  });

  it("the Scholar's token requests come first in the queue and can be marked done", async () => {
    await db.prepare("INSERT INTO requests (id, type, text, at) VALUES ('tok-1', 'scholar-token', 'USD1 (USD1): from the WLFI answer', '2026-11-24')").run();
    const q = (await (await call("/analyst/queue")).json()) as any;
    expect(q.requests.map((r: any) => r.id)).toEqual(["tok-1"]);
    expect((await post("/analyst/requests/tok-1/done", { result: "Registered as SCCF-0166 and drafted" })).status).toBe(200);
    expect(((await (await call("/analyst/queue")).json()) as any).requests).toEqual([]);
    expect((await post("/analyst/requests/nope/done", {})).status).toBe(422);
  });
});

describe("CoinMarketCap client", () => {
  it("fetchListings sends the key and returns id, symbol, name and rank", async () => {
    let seen: Request | undefined;
    const fake = async (req: Request) => {
      seen = req;
      return Response.json({ data: [{ id: 1, symbol: "BTC", name: "Bitcoin", cmc_rank: 1, quote: {} }] });
    };
    expect(await fetchListings("k-123", 200, fake)).toEqual([{ id: 1, symbol: "BTC", name: "Bitcoin", cmc_rank: 1 }]);
    expect(seen!.headers.get("X-CMC_PRO_API_KEY")).toBe("k-123");
    expect(new URL(seen!.url).searchParams.get("limit")).toBe("200");
  });

  it("fetchInfo returns identity and contract addresses", async () => {
    const fake = async () => Response.json({ data: { "3408": { id: 3408, name: "USDC", symbol: "USDC", slug: "usd-coin",
      urls: { website: ["https://www.circle.com"] },
      contract_address: [{ contract_address: "0xa0b8", platform: { name: "Ethereum" } }] } } });
    expect(await fetchInfo("k", [3408], fake)).toEqual({
      "3408": { id: 3408, name: "USDC", symbol: "USDC", slug: "usd-coin", website: "https://www.circle.com", contracts: [{ chain: "Ethereum", address: "0xa0b8" }] },
    });
  });

  it("a CoinMarketCap error is thrown, not stored", async () => {
    const fake = async () => new Response("nope", { status: 401 });
    await expect(fetchListings("bad", 10, fake)).rejects.toThrow(/401/);
  });
});

describe("wrapped tokens take the underlying's ruling", () => {
  beforeAll(async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0013', 'Bitcoin', 'BTC', 'NATIVE')"),
      db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0113', 'Wrapped Bitcoin', 'WBTC', 'WRAP')"),
      db.prepare("INSERT OR IGNORE INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('BTC-1', 'SCCF-0013', '1.0', 'Halal', 'H1', '2026-10-30')"),
      db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES ('BTC-1', 'approved', 'Dr. Farrukh Habib', '2026-10-30T00:00:00Z')"),
    ]);
  });
  const wbtc = {
    assetId: "SCCF-0113", section: "WRAP", confidence: "Medium", underlyingAssetId: "SCCF-0013",
    answers: { ...ZERO_WRAP, "WRAP-1": "no", "WRAP-2": "no", "WRAP-3": "no", "WRAP-4": "no", "WRAP-OUT": "no" },
    publicFields: { what: "a version of bitcoin on Ethereum, backed one-for-one", why: "It takes the ruling of bitcoin itself.", how: "Hold and use it as you would bitcoin." },
  };

  it("WRAP-5 stores the underlying's approved status and code", async () => {
    const res = await post("/analyst/drafts", wbtc);
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ status: "Halal", code: "H1", decidingCheckId: "WRAP-5" });
    const card = JSON.parse((await db.prepare("SELECT card_json FROM public_fields WHERE ruling_id = ?").bind(body.rulingId).first<{ card_json: string }>())!.card_json);
    expect(card.tiles.every((t: any) => t.line.length > 0)).toBe(true);
    // The original is stored with the draft, so the copy can follow it later.
    expect(await db.prepare("SELECT underlying_asset_id, has_feature FROM ruling_underlying WHERE ruling_id = ?").bind(body.rulingId).first())
      .toEqual({ underlying_asset_id: "SCCF-0013", has_feature: 0 });
  });

  it("WRAP-4 takes the stricter of the underlying and the added feature", async () => {
    const res = await post("/analyst/drafts", { ...wbtc, answers: { ...wbtc.answers, "WRAP-4": "yes" }, feature: { section: "LST", answers: { "LST-1": "yes" } } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ status: "Haram", code: "R1", decidingCheckId: "WRAP-4" });
    expect((await db.prepare("SELECT has_feature FROM ruling_underlying WHERE ruling_id = ?").bind(body.rulingId).first<{ has_feature: number }>())?.has_feature).toBe(1);
  });

  it("a draft for a copy the Scholar sent for its own ruling links the copy to the new token, whatever the result", async () => {
    const at = "2026-12-18T00:00:00Z", address = "0x00000000000000000000000000000000000000b7";
    await db.batch([
      db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('SCCF-9001', 'Peg Bitcoin', 'PBTC', 'WRAP')"),
      db.prepare("INSERT INTO copies (id, original_asset_id, name, ticker, kind, created_at) VALUES ('SCCF-0013-C01', 'SCCF-0013', 'Peg Bitcoin', 'PBTC', 'bridged', ?)").bind(at),
      db.prepare("INSERT INTO copy_checks (id, copy_id, backing_held_by, backing_name, backing_verifiable, added_feature, chain_ids, addresses, summary, evidence, created_at) VALUES ('CK-PB', 'SCCF-0013-C01', 'custodian', 'X', 'no', 'no', '[56]', ?, 's', '[]', ?)").bind(JSON.stringify([{ chainId: 56, address }]), at),
      db.prepare("INSERT INTO copy_decisions (check_id, copy_id, decision, by_whom, at) VALUES ('CK-PB', 'SCCF-0013-C01', 'own_ruling', 'x', ?)").bind(at),
    ]);
    const linked = () => db.prepare("SELECT asset_id FROM copy_own_assets WHERE copy_id = 'SCCF-0013-C01'").first();
    // WRAP-1 yes (backing lost) decides without taking the original's ruling.
    const res = await post("/analyst/drafts", { ...wbtc, assetId: "SCCF-9001", answers: { ...wbtc.answers, "WRAP-1": "yes" }, networks: [{ network: "BNB Chain", address }] });
    expect(res.status).toBe(201);
    expect(((await res.json()) as any).status).not.toBe("Halal");
    expect(await linked()).toEqual({ asset_id: "SCCF-9001" });
  });

  it("refuses a wrapped token whose underlying has no approved ruling", async () => {
    const res = await post("/analyst/drafts", { ...wbtc, underlyingAssetId: "SCCF-0104" });
    expect(res.status).toBe(422);
  });
});

it("refuses a re-review that supersedes another asset's ruling", async () => {
  const res = await post("/analyst/drafts", { ...usdcDraft, supersedes: "BTC-1" });
  expect(res.status).toBe(422);
  expect(((await res.json()) as any).error).toMatch(/supersedes/);
});

describe("returned and reopened tokens are first in the AI Analyst's work list", () => {
  it("GET /queue lists each returned token under redrafts, with the note and the ruling to supersede, until a new draft arrives", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0990', 'Redraft Coin', 'RDC', 'EXCH')").run();
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES ('RD-1', 'SCCF-0990', '1.0', 'Doubtful', 'D5', 'Medium', 'Re-review', 'EXCH-OUT', '2026-12-08T10:00:00Z')`).run();
    await db.prepare(`INSERT INTO questions (id, asset_id, ruling_id, question, answer, answered_at, applied)
      VALUES ('Q-RD1', 'SCCF-0990', 'RD-1', 'Returned by the Scholar: redraft this token following the answer.', 'Halal (H2)', '2026-12-08T12:00:00Z', 0)`).run();
    const q = (await (await call("/analyst/queue")).json()) as any;
    expect(q.redrafts).toEqual([expect.objectContaining({ questionId: "Q-RD1", assetId: "SCCF-0990", supersedes: "RD-1", note: "Halal (H2)" })]);
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at, supersedes)
      VALUES ('RD-2', 'SCCF-0990', '1.0', 'Halal', 'H2', 'Medium', 'Re-review', 'EXCH-5', '2026-12-10T10:00:00Z', 'RD-1')`).run();
    const after = (await (await call("/analyst/queue")).json()) as any;
    expect(after.redrafts.map((r: any) => r.assetId)).not.toContain("SCCF-0990");
  });

  it("marking the answer applied without a new draft does not drop the token from redrafts", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0991', 'Sticky Coin', 'STK', 'EXCH')").run();
    await db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, review_type, deciding_check, created_at)
      VALUES ('RD-3', 'SCCF-0991', '1.0', 'Doubtful', 'D1', 'Low', 'First', 'EXCH-4', '2026-12-08T10:00:00Z')`).run();
    await db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES ('SCCF-0991', 'RD-3', 'Return', '2026-12-09T09:00:00Z', 'Doubtful, explain the games.')").run();
    await db.prepare(`INSERT INTO questions (id, asset_id, ruling_id, question, answer, answered_at, applied)
      VALUES ('Q-RD3', 'SCCF-0991', 'RD-3', 'Returned by the Scholar: redraft this token following the answer.', 'Doubtful, explain the games.', '2026-12-09T09:00:00Z', 1)`).run();
    const q = (await (await call("/analyst/queue")).json()) as any;
    expect(q.redrafts.map((r: any) => r.assetId)).toContain("SCCF-0991");
  });

  it("each call to the work list or the answers records when the AI Analyst last checked in", async () => {
    await call("/analyst/answers");
    const row = await db.prepare("SELECT value FROM meta WHERE key = 'analyst_seen'").first<{ value: string }>();
    expect(Date.parse(row!.value)).toBeGreaterThan(Date.now() - 60_000);
  });
});

describe("AI Analyst check-in and answers", () => {
  const meta = async () => Object.fromEntries((await db.prepare("SELECT key, value FROM meta").all<{ key: string; value: string }>()).results.map((r) => [r.key, r.value]));

  it("every accepted call is a check-in; only reads set the read time; a refused key records nothing", async () => {
    await db.prepare("DELETE FROM meta").run();
    await app.request("/analyst/queue", { headers: { Authorization: "Bearer wrong" } }, env);
    expect(await meta()).toEqual({});
    const res = await rawPost("/analyst/events", { assetId: "nope", type: "Note", detail: "x" });
    expect(res.status).toBeGreaterThanOrEqual(400); // a refused write is not a check-in either
    expect(await meta()).toEqual({});
    await rawPost("/analyst/assets", { name: "Checkin Coin", ticker: "CHK", class: "UTIL" });
    const afterPost = await meta();
    expect(Object.keys(afterPost)).toEqual(["analyst_seen"]);
    const q = await call("/analyst/queue");
    expect(q.headers.get("Cache-Control")).toBe("no-store");
    expect(Object.keys(await meta()).sort()).toEqual(["analyst_read", "analyst_seen"]);
  });

  it("answers carry the token's name and ticker", async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0993', 'LEO Token', 'LEO', 'EXCH')"),
      db.prepare(`INSERT INTO questions (id, asset_id, question, answer, answered_at, applied)
        VALUES ('Q-NAME', 'SCCF-0993', 'Returned by the Scholar: redraft this token following the answer.', 'Explain the burn.', '2026-12-09T09:00:00Z', 0)`),
    ]);
    const answers = (await (await call("/analyst/answers")).json()) as any[];
    expect(answers.find((a) => a.id === "Q-NAME")).toMatchObject({ asset_id: "SCCF-0993", name: "LEO Token", ticker: "LEO" });
  });
});

describe("no duplicate rulings, and every draft names the token's networks", () => {
  it("refuses a second draft of a token already drafted and auto-confirmed in this run, naming the first", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class, old_status, old_code) VALUES ('SCCF-0995', 'Curve-like', 'CRVX', 'FIAT', 'Halal', 'H2')").run();
    const first = await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0995" });
    expect(first.status).toBe(201);
    const { rulingId } = (await first.json()) as any;
    await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'standing', 'standing', ?)").bind(rulingId, new Date().toISOString()).run();
    const again = await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0995" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as any).error).toContain(rulingId);
    const n = await db.prepare("SELECT COUNT(*) AS n FROM rulings WHERE asset_id = 'SCCF-0995'").first<{ n: number }>();
    expect(n!.n).toBe(1);
    // Naming the just-confirmed ruling as the one replaced is a deliberate re-review, not a duplicate.
    expect((await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0995", supersedes: rulingId })).status).toBe(201);
  });

  it("still accepts a redraft when the Scholar reopened or returned the token after that draft", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0996', 'Reopened-like', 'RPX', 'FIAT')").run();
    const { rulingId } = (await (await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0996" })).json()) as any;
    await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Scholar', ?)").bind(rulingId, new Date().toISOString()).run();
    await db.prepare("INSERT INTO questions (id, asset_id, ruling_id, question, answer, answered_at, applied) VALUES ('Q-RPX', 'SCCF-0996', ?, 'Reopened by the Scholar: redraft this token following the answer.', 'Check again.', ?, 0)")
      .bind(rulingId, new Date(Date.now() + 1000).toISOString()).run();
    expect((await post("/analyst/drafts", { ...usdcDraft, assetId: "SCCF-0996", supersedes: rulingId })).status).toBe(201);
  });

  it("refuses a draft with no networks; a native coin gives its chain with address 'native'", async () => {
    const none = await rawPost("/analyst/drafts", { ...sourced({ ...usdcDraft, assetId: "SCCF-0201" }), networks: [] });
    expect(none.status).toBe(422);
    expect(((await none.json()) as any).error).toMatch(/networks/);
    const missing = { ...sourced({ ...usdcDraft, assetId: "SCCF-0201" }) }; delete missing.networks;
    expect((await rawPost("/analyst/drafts", missing)).status).toBe(422);
  });
});

describe("the AI Analyst can look up a token's SCCF id", () => {
  it("GET /assets?q= finds by name or ticker and says whether it has an approved ruling", async () => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES ('SCCF-0998', 'Bitcoin Lookalike', 'BTCX', 'NATIVE')").run();
    const res = await call("/analyst/assets?q=btcx");
    expect(res.status).toBe(200);
    const list = (await res.json()) as any[];
    expect(list).toEqual([expect.objectContaining({ id: "SCCF-0998", name: "Bitcoin Lookalike", ticker: "BTCX", approved: false })]);
    expect((await call("/analyst/assets?q=a")).status).toBe(422);
  });
});

describe("a token approved after a return note", () => {
  it("leaves the redraft list: the Scholar has settled it", async () => {
    const { approve } = await import("../src/review/approve");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('SET-1', 'Settled', 'SET', 'UTIL')"),
      env.DB.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('SET-a', 'SET-1', '1.0', 'Halal', 'H1', '2026-12-21T20:00:00Z')"),
      env.DB.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('SET-b', 'SET-1', '1.0', 'Halal', 'H1', '2026-12-21T21:00:00Z')"),
      env.DB.prepare("INSERT INTO questions (id, asset_id, ruling_id, question, answer, answered_at) VALUES ('SET-q', 'SET-1', 'SET-a', 'Returned by the Checker: prepare this token again.', 'The result does not follow the answer.', '2026-12-22T00:45:00Z')"),
      env.DB.prepare("INSERT INTO draft_checks VALUES ('SET-a', 'SET-1', 'returned', 'x', '[]', '[]', '2026-12-22T00:45:00Z')"),
      env.DB.prepare("INSERT INTO draft_checks VALUES ('SET-b', 'SET-1', 'passed', 'x', '[]', '[]', '2026-12-22T00:45:00Z')"),
      env.DB.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES ('SET-1', 'SET-a', 'Return', '2026-12-22T00:45:00Z', 'By the Checker')"),
    ]);
    const queue = async () => ((await (await app.request("/analyst/queue", { headers: { Authorization: "Bearer test-analyst-key" } }, env)).json()) as any).redrafts.map((r: any) => r.assetId);
    // The note reaches the AI Analyst through both lists, so both must let go of it.
    const answers = async () => ((await (await app.request("/analyst/answers", { headers: { Authorization: "Bearer test-analyst-key" } }, env)).json()) as any).map((q: any) => q.asset_id);
    const stage = async () => (await (await import("../src/tokens")).tokenList(env.DB, "SET-1"))[0].stage;
    expect(await queue()).toContain("SET-1");
    expect(await answers()).toContain("SET-1");
    await approve(env.DB, "SET-b", "Shariah Scholar");
    expect(await queue()).not.toContain("SET-1");
    expect(await answers()).not.toContain("SET-1");
    expect(await stage()).toBe("published");
    // An answer he gives after the approval still reaches the AI Analyst.
    await env.DB.prepare("INSERT INTO questions (id, asset_id, question, answer, answered_at) VALUES ('SET-later', 'SET-1', 'Reopened by the Scholar: redraft', 'Look again', '2099-01-01T00:00:00Z')").run();
    expect(await answers()).toContain("SET-1");
  });
});
