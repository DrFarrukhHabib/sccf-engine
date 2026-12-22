import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { importCatalog } from "../src/catalog/load";
import { decideQuality, examine, qualityView, runQuality } from "../src/quality";
import { reopen } from "../src/review/approve";
import { dataCheck } from "../src/health";
import { QualityPage } from "../src/views/pages";
import worker, { QUALITY_CRON } from "../src/index";

// Data check (launch checklist stage 5): reports what is wrong, missing or inconsistent in the published rulings.
const db = env.DB;
const OK = { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no", "UTIL-1": "no", "UTIL-2": "no", "UTIL-OUT": "no" };
let n = 0;
interface Opt { name?: string; ticker?: string; cls?: string; status?: string; code?: string; answers?: Record<string, string> | null; pages?: number; network?: string; address?: string | null;
  cg?: string | null; confidence?: string; what?: string | null; briefing?: string; at?: string }
async function ruled(id: string, o: Opt = {}) {
  n++;
  const name = o.name ?? `Asset${id}`, answers = o.answers === undefined ? { ...OK, [`X-${id}`]: "no" } : o.answers, pages = o.pages ?? 3;
  await db.batch([
    db.prepare("INSERT INTO assets (id, name, ticker, class, coingecko_id) VALUES (?, ?, ?, ?, ?)").bind(id, name, o.ticker ?? id, o.cls ?? "UTIL", o.cg === undefined ? `cg-${id.toLowerCase()}` : o.cg),
    db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, class, confidence, checks_structured, briefing, created_at) VALUES (?, ?, '1.0', ?, ?, ?, ?, ?, ?, '2026-12-01T00:00:00Z')")
      .bind(`${id}-r`, id, o.status ?? "Halal", o.code ?? "H1", o.cls ?? "UTIL", o.confidence ?? "High", answers ? 1 : 0, o.briefing ?? `${name} is a token.`),
    db.prepare("INSERT INTO public_fields (ruling_id, what, why, how) VALUES (?, ?, 'b', 'c')").bind(`${id}-r`, o.what === undefined ? "a token" : o.what),
    db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', ?)").bind(`${id}-r`, o.at ?? "2026-12-02T00:00:00Z"),
    ...(o.address === null ? [] : [db.prepare("INSERT INTO network_addresses (asset_id, ruling_id, network, address) VALUES (?, ?, ?, ?)")
      .bind(id, `${id}-r`, o.network ?? "Ethereum", o.address ?? `0x${String(n).padStart(40, "a")}`)]),
    ...Object.entries(answers ?? {}).map(([c, a], i) => db.prepare("INSERT INTO ruling_checks (ruling_id, check_id, answer, source_url) VALUES (?, ?, ?, ?)").bind(`${id}-r`, c, a, `https://example.org/${i % pages}`)),
  ]);
}
const found = async () => (await examine(db)).findings.map((f) => `${f.check}:${f.tokens.map((t) => t.assetId).sort().join("+")}`);

beforeAll(async () => { await importCatalog(db, fixture as any); });

describe("the data check", () => {
  it("finds nothing in a clean ruling, and reads withdrawn or unapproved rulings not at all", async () => {
    await ruled("Q1");
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('Q1-draft', 'Q1', '1.0', 'Haram', 'H1', '2026-12-05')").run();
    await ruled("Q2", { code: "R1" });
    await db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES ('Q2', 'Q2-r', 'Return', '2026-12-06', 'Withdrawn: x')").run();
    expect(await examine(db)).toMatchObject({ rulings: 1, findings: [] });
  });

  it("finds each kind of problem, and only where it is", async () => {
    await ruled("CODE", { status: "Doubtful", code: "H1", answers: null });
    await ruled("DERIVE", { status: "Haram", code: "R1" });
    await ruled("PREZERO", { answers: { "UTIL-1": "no", "UTIL-2": "no", "UTIL-OUT": "no", "Z-1": "no" } }); // older than the ZERO gate: right
    await ruled("MISS", { what: null, address: null });
    await ruled("ADDR", { address: "0x123" });
    await ruled("SHA", { address: "0x" + "B".repeat(40) });
    await ruled("SHB", { address: "0x" + "b".repeat(40), network: "ethereum mainnet" });
    await ruled("OTHERCHAIN", { address: "0x" + "b".repeat(40), network: "Avalanche" });
    await ruled("IDA", { cg: "same" });
    await ruled("IDB", { cg: "same" });
    await ruled("NAMED", { briefing: "A tapping game in a messaging app." });
    await ruled("FRA", { name: "Fraxland Coin" });
    await ruled("FRB", { name: "Fraxland Dollar", status: "Doubtful", code: "D1", answers: null });
    await ruled("THIN", { pages: 1 });
    await ruled("LOW", { confidence: "Low" });
    await ruled("NETW", { network: "Binance (off-chain ledger, not withdrawable)", address: "n/a" });
    await ruled("NOCG", { cg: null });
    await ruled("TKA", { ticker: "TWIN" });
    await ruled("TKB", { ticker: "twin" });
    expect((await found()).sort()).toEqual([
      "address:ADDR", "code:CODE", "coingecko:NOCG", "derive:DERIVE", "identity:NAMED", "ids:IDA+IDB", "low:LOW", "missing:MISS", "network:NETW",
      "shared:SHA+SHB", "similar:FRA+FRB", "sources:THIN", "ticker:TKA+TKB", "unrecorded:CODE", "unrecorded:FRB",
    ].sort());
    const f = (await examine(db)).findings;
    expect(f.find((x) => x.check === "derive")!.detail).toBe("Published: Haram, R1. The answers give: Halal, H1.");
    expect(f.find((x) => x.check === "missing")!.detail).toBe("Missing: what it is, contract addresses.");
  });

  it("finds two tokens with the same answers and different results", async () => {
    await ruled("SAMEA", { answers: { ...OK, "Y-1": "no" } });
    await ruled("SAMEB", { answers: { ...OK, "Y-1": "no" }, code: "H2" });
    expect(await found()).toContain("answers:SAMEA+SAMEB");
  });
});

describe("what is not a problem", () => {
  it("tokenized shares are compared within one issuer's programme, not by company", async () => {
    await ruled("BS1", { name: "Acme Tokenized bStocks", cls: "STOCK", status: "Doubtful", code: "D1", answers: null });
    await ruled("BS2", { name: "Globex Tokenized bStocks", cls: "STOCK", status: "Check the company", code: "S1", answers: null });
    await ruled("XS1", { name: "Acme tokenized stock (xStock)", cls: "STOCK", status: "Haram", code: "R1", answers: null });
    const f = (await found()).filter((x) => /BS1|XS1/.test(x) && x.startsWith("similar"));
    expect(f).toEqual(["similar:BS1+BS2"]);
  });
  it("the same answers may carry different codes where the rulebook leaves the code to the business", async () => {
    const a = { "ZERO-1": "yes", "ZERO-2": "no", "ZERO-3": "no", "ZERO-4": "no", "EXCH-1": "yes" };
    await ruled("EXA", { cls: "EXCH", status: "Haram", code: "R1", answers: a });
    await ruled("EXB", { cls: "EXCH", status: "Haram", code: "R2", answers: a });
    expect((await found()).filter((x) => x.includes("EXA"))).toEqual([]);
  });
  it("Tether's own spelling counts as the name", async () => {
    await ruled("USAX", { name: "USAT", ticker: "USAT", briefing: "USA₮ is Tether's coin for the American market." });
    expect((await found()).filter((x) => x === "identity:USAX")).toEqual([]);
  });
});

describe("the Scholar's decisions", () => {
  it("an accepted point does not come back; a token has one row; no ruling changes", async () => {
    const before = await db.prepare("SELECT COUNT(*) AS n FROM signatures").first();
    await runQuality(db);
    expect((await dataCheck(db, new Date())).level).toBe("amber");
    const first = await qualityView(db);
    // Every token appears in one row only, with all its points: CODE has two.
    const shown = first.rows.flatMap((r) => r.tokens.map((t) => t.assetId));
    expect(new Set(shown).size).toBe(shown.length);
    const row = first.rows.find((r) => r.tokens[0].assetId === "CODE")!;
    expect(row.points.map((p) => p.check).sort()).toEqual(["code", "unrecorded"]);
    // Missing parts are the AI Analyst's work, not a question to the Scholar.
    expect(first.handled.find((f) => f.check === "missing")!.why).toBe("the AI Analyst is completing it");
    await decideQuality(db, { row: row.id }, "Shariah Scholar");
    await expect(decideQuality(db, { row: row.id }, "Shariah Scholar")).rejects.toThrow(/no longer open/);
    const v = await qualityView(db);
    expect(v.rows.some((r) => r.id === row.id)).toBe(false);
    expect(v.accepted.length).toBe(2);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM signatures").first()).toEqual(before);
  });

  it("the spot-check list is fixed, keeps to its shares, and shortens as rulings are confirmed", async () => {
    for (let i = 0; i < 15; i++) await ruled(`SP${i}`);
    await ruled("NEW", { at: "2026-12-25T00:00:00Z" });
    const a = await runQuality(db), b = await runQuality(db);
    expect(a.sample).toEqual(b.sample);
    expect(a.sample.filter((s) => s.status === "Halal")).toHaveLength(12);
    expect(a.sample.some((s) => s.assetId === "NEW")).toBe(false);
    await decideQuality(db, { spot: a.sample[0].rulingId }, "Shariah Scholar");
    await expect(decideQuality(db, { spot: "nope" }, "x")).rejects.toThrow(/not waiting in the spot-check list/);
    const html = String(QualityPage({ v: await qualityView(db) }));
    expect(html).not.toContain(`name="spot" value="${a.sample[0].rulingId}"`);
    expect(html).toContain(`name="spot" value="${a.sample[1].rulingId}"`);
    expect(html).toContain("Points for you");
  });

  it("a ruling sent for redrafting leaves the spot-check and the open points, and no other takes its place", async () => {
    const v = await qualityView(db);
    const [a, b] = v.left;
    await reopen(db, a.rulingId, "Check again", false);
    await reopen(db, b.rulingId, "Wrong result", true);
    const point = v.open.find((f) => f.check === "low")!;
    await reopen(db, point.tokens[0].rulingId, "Add the text", false);
    for (const again of [false, true]) {
      if (again) await runQuality(db);
      const w = await qualityView(db);
      expect(w.left.map((s) => s.rulingId)).toEqual(v.left.map((s) => s.rulingId).filter((id) => ![a.rulingId, b.rulingId, point.tokens[0].rulingId].includes(id)));
      expect(w.left.some((s) => s.rulingId === a.rulingId || s.rulingId === b.rulingId)).toBe(false);
      expect(w.open.some((f) => f.key === point.key)).toBe(false);
      expect(w.handled.find((f) => f.key === point.key)!.why).toBe("being redrafted");
    }
    const html = String(QualityPage({ v: await qualityView(db) }));
    expect(html).toContain("Nothing for you to do here");
    expect(html).toContain(`action="/desk/rulings/${(await qualityView(db)).left[0].rulingId}/reopen"`);
    expect(html).toContain("Read the ruling");
  });

  it("a token with a draft on To do is not asked about here, cannot be reopened, and its old points end with the new ruling", async () => {
    const at = (await qualityView(db)).open.find((f) => f.check === "coingecko")!;
    const { assetId, rulingId } = at.tokens[0];
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('ONE-new', ?, '1.0', 'Doubtful', 'D1', '2026-12-30T00:00:00Z')").bind(assetId).run();
    let v = await qualityView(db);
    expect(v.open.some((f) => f.key === at.key)).toBe(false);
    expect(v.handled.find((f) => f.key === at.key)!.why).toMatch(/decide it in the Inbox/);
    await expect(reopen(db, rulingId, "Change it", false)).rejects.toThrow(/already waiting on To do/);
    await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES ('ONE-new', 'approved', 'Shariah Scholar', '2026-12-30T01:00:00Z')").run();
    v = await qualityView(db); // no new run yet
    expect([...v.open, ...v.handled].some((f) => f.key === at.key)).toBe(false);
  });

  it("runs on its own cron", async () => {
    const waits: Promise<unknown>[] = [];
    const count = async () => (await db.prepare("SELECT COUNT(*) AS n FROM job_runs WHERE job = 'quality'").first<{ n: number }>())!.n;
    const was = await count();
    await worker.scheduled({ cron: QUALITY_CRON, scheduledTime: 0, noRetry() {} } as ScheduledController, env as any,
      { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} } as unknown as ExecutionContext);
    await Promise.all(waits);
    expect(await count()).toBe(was + 1);
  });

  it("copes with the full register (400 rulings)", async () => {
    for (let i = 0; i < 400; i++) await ruled(`BIG${i}`);
    const q = await examine(db);
    expect(q.rulings).toBeGreaterThan(400);
  }, 60_000);
});
