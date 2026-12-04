import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { importCatalog } from "../src/catalog/load";
import sql from "../migrations/0008_returned_to_answers.sql?raw";

const db = env.DB;
const ruling = (id: string, asset: string, created: string, supersedes: string | null = null) =>
  db.prepare(`INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, deciding_check, created_at, supersedes)
    VALUES (?, ?, '1.0', 'Doubtful', 'D1', 'Low', 'EXCH-4', ?, ?)`).bind(id, asset, created, supersedes);
const ret = (asset: string, id: string, note: string) =>
  db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Return', '2026-12-03T10:00:00Z', ?)").bind(asset, id, note);

beforeAll(async () => {
  await importCatalog(db, fixture as any);
  const st = ["M-1", "M-2", "M-3", "M-4"].map((a) => db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'EXCH')").bind(a, a, a));
  await db.batch([
    ...st,
    ruling("X-1", "M-1", "2026-12-01"), ret("M-1", "X-1", "Waiting return"),                      // still waiting: gets an answer
    ruling("X-2", "M-2", "2026-11-28"), ret("M-2", "X-2", "Handled"), ruling("X-2b", "M-2", "2026-11-29", "X-2"), // redrafted already
    ruling("X-3", "M-3", "2026-11-28"),                                                              // approved then withdrawn: not a return
    db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES ('X-3', 'approved', 'Shariah Scholar', '2026-11-29')"),
    ret("M-3", "X-3", "Withdrawn: x"),
    ruling("X-4", "M-4", "2026-11-28"), ret("M-4", "X-4", "Old"), ruling("X-4b", "M-4", "2026-11-30"), // a newer draft exists
  ]);
  for (const stmt of sql.split(";").map((s: string) => s.trim()).filter((s: string) => s && !s.split("\n").every((l: string) => l.startsWith("--"))))
    await db.prepare(stmt).run();
});

describe("migration 0008: earlier returns reach the AI Analyst", () => {
  it("gives only still-waiting returns an answered question with the Scholar's note", async () => {
    const { results } = await db.prepare("SELECT ruling_id, answer, applied FROM questions ORDER BY ruling_id").all();
    expect(results).toEqual([{ ruling_id: "X-1", answer: "Waiting return", applied: 0 }]);
  });
});
