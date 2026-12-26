import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { fetchAccountUsage, usageCheck } from "../src/usage";

const NOW = new Date("2026-12-10T04:47:00Z");
const answer = (reads: [string, number, number][], storage: [string, string, number][] | "refuse" = []) => async (_u: string, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  expect(body.variables).toEqual({ accountTag: "acct", start: "2026-12-09", end: "2026-12-10" });
  expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  if (String(body.query).includes("d1StorageAdaptiveGroups")) {
    if (storage === "refuse") return Response.json({ data: null, errors: [{ message: "unknown field databaseSizeBytes" }] });
    return Response.json({ data: { viewer: { accounts: [{ d1StorageAdaptiveGroups: storage.map(([date, databaseId, b]) => ({ max: { databaseSizeBytes: b }, dimensions: { date, databaseId } })) }] } } });
  }
  return Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: reads.map(([date, r, w]) => ({ sum: { rowsRead: r, rowsWritten: w }, dimensions: { date } })) }] } } });
};
const ENV = { DB: env.DB, CF_ACCOUNT_ID: "acct", CF_ANALYTICS_TOKEN: "tok" };

describe("database usage check", () => {
  it("adds up each day's reads and writes and the newest storage of every database", async () => {
    const u = await fetchAccountUsage("acct", "tok", NOW, answer(
      [["2026-12-09", 1_000_000, 2_000], ["2026-12-09", 500_000, 1_000], ["2026-12-10", 200_000, 300]],
      [["2026-12-09", "a", 10], ["2026-12-10", "a", 20], ["2026-12-10", "b", 5]],
    ));
    expect(u.days).toEqual([{ date: "2026-12-09", rowsRead: 1_500_000, rowsWritten: 3_000 }, { date: "2026-12-10", rowsRead: 200_000, rowsWritten: 300 }]);
    expect(u.storageBytes).toBe(25);
  });

  it("still reports reads and writes when Cloudflare refuses the storage question", async () => {
    const c = await usageCheck(ENV, NOW, answer([["2026-12-09", 1_000_000, 100]], "refuse"));
    expect(c.level).toBe("green");
    expect(c.reason).toMatch(/^Busiest day 1\.0M of 833\.3M rows read \(0%\)/);
    expect(c.reason).not.toMatch(/account storage/);
  });

  it("is green well inside the limits and says the numbers in one line", async () => {
    const c = await usageCheck(ENV, NOW, answer([["2026-12-09", 1_200_000, 3_400]], [["2026-12-10", "a", 12_000_000]]));
    expect(c.level).toBe("green");
    expect(c.reason).toMatch(/^Busiest day 1\.2M of 833\.3M rows read \(0%\) and 3,400 of 1\.7M written \(0%\); database \d+ MB of 10 GB \(\d+%\); account storage 12 MB of 5 GB \(0%\)\.$/);
  });

  it("warns at 60% of a limit and turns red at 85%", async () => {
    const amber = await usageCheck(ENV, NOW, answer([["2026-12-09", 520_000_000, 100]]));
    expect(amber.level).toBe("amber");
    expect(amber.reason).toMatch(/^Early warning, over 60% of what the plan includes: busiest day 520\.0M of 833\.3M rows read \(62%\)/);
    const red = await usageCheck(ENV, NOW, answer([["2026-12-09", 100, 1_500_000]]));
    expect(red.level).toBe("red");
    expect(red.reason).toMatch(/^Close to what the plan includes: .*1\.5M of 1\.7M written \(90%\)/);
    expect((await usageCheck(ENV, NOW, answer([["2026-12-09", 0, 0]], [["2026-12-10", "a", 4_500_000_000]]))).level).toBe("red");
  });

  it("a day that used up the old free plan is no longer an alarm (25 December 2026)", async () => {
    expect((await usageCheck(ENV, NOW, answer([["2026-12-09", 5_400_000, 9_000]]))).level).toBe("green");
  });

  it("is amber, with the database size, when the analytics token is not set or Cloudflare refuses", async () => {
    const missing = await usageCheck({ DB: env.DB }, NOW);
    expect(missing.level).toBe("amber");
    expect(missing.reason).toMatch(/not connected yet .*database \d+ MB of 10 GB/);
    const refused = await usageCheck(ENV, NOW, async () => new Response("no", { status: 403 }));
    expect(refused.level).toBe("amber");
    expect(refused.reason).toMatch(/Could not read daily reads and writes from Cloudflare \(Cloudflare answered 403\)/);
    const gqlError = await usageCheck(ENV, NOW, async () => Response.json({ data: null, errors: [{ message: "not authorized for that account" }] }));
    expect(gqlError.reason).toMatch(/not authorized for that account/);
  });
});
