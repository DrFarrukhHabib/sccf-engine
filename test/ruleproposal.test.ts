import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// The test database starts without tokens, so the migration adds nothing there: run its statement again with one token.
describe("rule proposal of 21 December 2026", () => {
  it("is added only to a database with tokens, undecided and not applied", async () => {
    const db = env.DB;
    const sql = (await import("../migrations/0026_rule_proposal_h2.sql?raw")).default as string;
    const insert = sql.slice(sql.indexOf("INSERT"));
    expect(await db.prepare("SELECT 1 FROM rule_proposals WHERE id = 'r-2026-12-21-h2-use-conditions'").first()).toBeNull();
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('RP-1', 'RP', 'RP', 'UTIL')").run();
    await db.prepare(insert).run();
    const r = await db.prepare("SELECT title, decision, applied, affects FROM rule_proposals WHERE id = 'r-2026-12-21-h2-use-conditions'").first<any>();
    expect(r).toMatchObject({ decision: null, applied: 0 });
    expect(r.title).toContain("H2");
    expect(r.affects).toContain("No published ruling is reopened");
  });
});
