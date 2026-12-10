import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { approve, returnWithNote } from "../src/review/approve";

// A replaced draft must never be approved or returned (code review of 10 December 2026, item 3).
const db = env.DB;
const draft = (id: string, created: string, supersedes: string | null = null) =>
  db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, supersedes, created_at) VALUES (?, 'RP-1', '1.0', ?, ?, ?, ?)")
    .bind(id, id.endsWith("old") ? "Halal" : "Haram", id.endsWith("old") ? "H1" : "R4", supersedes, created).run();

beforeAll(async () => {
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')"),
    db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('RP-1', 'Replaced Coin', 'RPC', 'UTIL')"),
  ]);
});

describe("replaced drafts", () => {
  it("a draft replaced by a newer draft cannot be approved or returned", async () => {
    await draft("A-old", "2026-12-01T00:00:00Z");
    await draft("A-new", "2026-12-02T00:00:00Z", "A-old");
    await expect(approve(db, "A-old", "Shariah Scholar")).rejects.toThrow(/replaced by a newer draft/);
    await expect(returnWithNote(db, "A-old", "fix it")).rejects.toThrow(/replaced by a newer draft/);
    await approve(db, "A-new", "Shariah Scholar");
  });

  it("an older draft cannot be approved once a newer ruling of the token is approved, even if not linked", async () => {
    await draft("B-old", "2026-12-01T12:00:00Z");
    await expect(approve(db, "B-old", "Shariah Scholar")).rejects.toThrow(/newer ruling of this token is already approved/);
    const sig = await db.prepare("SELECT COUNT(*) AS n FROM signatures WHERE ruling_id IN ('A-old', 'B-old')").first<{ n: number }>();
    expect(sig!.n).toBe(0);
  });
});
