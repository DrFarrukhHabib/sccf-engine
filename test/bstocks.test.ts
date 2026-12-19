import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import sql from "../migrations/0024_bstocks_decision.sql?raw";
import { REDRAFTS_SQL } from "../src/routes/analyst";
import { isPublic } from "../src/review/approve";

// The Scholar's decision of 19 December 2026 reopens four bStocks rulings, as the desk's reopen button does.
it("reopens only the four named bStocks, keeps them public, and puts them on the redraft list", async () => {
  const db = env.DB;
  await db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')").run();
  for (const [t, name, approved] of [["QQQB", "Invesco QQQ Trust Tokenized bStocks", 1], ["SOXLB", "Semicon Bull 3X ETF Tokenized bStocks", 1], ["NVDAB", "NVIDIA Tokenized bStocks", 0], ["GOOGLB", "Some other token", 1]] as const) {
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'STOCK')").bind(`BS-${t}`, name, t).run();
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', 'Doubtful', 'D1', '2026-12-10T00:00:00Z')").bind(`BS-${t}-r`, `BS-${t}`).run();
    if (approved) await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', '2026-12-11T00:00:00Z')").bind(`BS-${t}-r`).run();
  }
  await db.prepare(sql.replace(/^--.*$/gm, "")).run();
  const { results } = await db.prepare(REDRAFTS_SQL).all<{ ticker: string; supersedes: string; note: string }>();
  expect(results.map((r) => r.ticker)).toEqual(["QQQB"]);
  expect(results[0].supersedes).toBe("BS-QQQB-r");
  expect(await isPublic(db, "BS-QQQB-r")).toBe(true);
});
