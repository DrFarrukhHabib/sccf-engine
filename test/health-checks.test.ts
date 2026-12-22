import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { analystCheck, asShown, backupCheck, jobCheck, latestHealth, rankingCheck, redraftCheck, runHealth, saveHealth, worst } from "../src/health";
import catalogFixture from "./fixtures/catalog-v1.json";
import { importCatalog } from "../src/catalog/load";
import { runQuality } from "../src/quality";
import { runDaily } from "../src/jobs/daily";
import worker, { HEALTH_CRON } from "../src/index";

const db = env.DB;
const NOW = new Date("2026-12-10T04:47:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
const run = (id: number, startedHoursAgo: number, report: object | null, finished = true) => ({
  id, started_at: hoursAgo(startedHoursAgo), finished_at: finished ? hoursAgo(startedHoursAgo - 0.1) : null, ok: 1, report: report ? JSON.stringify(report) : null,
});

beforeEach(async () => {
  await db.batch(["meta", "job_runs", "market_snapshots", "questions"].map((t) => db.prepare(`DELETE FROM ${t}`)));
  for (const o of (await env.BACKUPS.list()).objects) await env.BACKUPS.delete(o.key);
});

describe("AI Analyst check", () => {
  const seen = (h: number) => db.batch(["analyst_seen", "analyst_read"].map((k) => db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind(k, hoursAgo(h))));
  it("is green within a day, amber after one missed run, red after two", async () => {
    expect((await analystCheck(db, NOW)).level).toBe("red");
    await seen(7); expect((await analystCheck(db, NOW)).level).toBe("green");
    await seen(31); const one = await analystCheck(db, NOW);
    expect(one.level).toBe("amber"); expect(one.reason).toMatch(/one run missed/);
    await seen(55); expect((await analystCheck(db, NOW)).level).toBe("red");
  });

  it("is amber when the AI Analyst submits work but its reads never reach the engine", async () => {
    const set = (k: string, h: number) => db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind(k, hoursAgo(h)).run();
    await set("analyst_seen", 6);
    const never = await analystCheck(db, NOW);
    expect(never.level).toBe("amber");
    expect(never.reason).toMatch(/have never reached the engine: it may be working from an old list/);
    await set("analyst_read", 40);
    expect((await analystCheck(db, NOW)).reason).toMatch(/last reached the engine 40 hours ago/);
    await set("analyst_read", 6);
    expect((await analystCheck(db, NOW)).level).toBe("green");
  });
});

describe("nightly job check", () => {
  it("is red when the job did not run or did not finish, amber when a step failed, green otherwise", async () => {
    expect((await jobCheck(null, NOW)).level).toBe("red");
    expect((await jobCheck(run(1, 30, { errors: [] }), NOW)).reason).toMatch(/Has not run since/);
    expect((await jobCheck(run(1, 1.5, null, false), NOW)).reason).toMatch(/did not finish/);
    const step = await jobCheck(run(1, 1.5, { errors: ["register: Sheets refused", "backup: R2 down"] }), NOW);
    expect(step.level).toBe("amber");
    expect(step.reason).toBe("Last night's job had a problem: register: Sheets refused.");
    expect((await jobCheck(run(1, 1.5, { errors: ["backup: R2 down"] }), NOW)).level).toBe("green");
  });
});

describe("backup check", () => {
  it("is red with no bucket, no recent backup, or a missing file; amber when much smaller than the previous one", async () => {
    expect((await backupCheck([], undefined, NOW)).reason).toMatch(/No backup bucket/);
    const failed = await backupCheck([run(2, 1.5, { backupKey: "", errors: ["backup: R2 down"] })], env.BACKUPS, NOW);
    expect(failed.level).toBe("red"); expect(failed.reason).toMatch(/Last error: R2 down/);
    expect((await backupCheck([run(2, 1.5, { backupKey: "exports/x/gone.json" })], env.BACKUPS, NOW)).reason).toMatch(/missing/);
    await env.BACKUPS.put("exports/2026-12-10/a.json", "x".repeat(1000));
    const small = [run(3, 1.5, { backupKey: "exports/2026-12-10/a.json", backupBytes: 1000 }), run(2, 25.5, { backupKey: "exports/2026-12-09/b.json", backupBytes: 5000 })];
    expect((await backupCheck(small, env.BACKUPS, NOW)).level).toBe("amber");
    small[1] = run(2, 25.5, { backupKey: "exports/2026-12-09/b.json", backupBytes: 1500 });
    expect((await backupCheck(small, env.BACKUPS, NOW)).level).toBe("green");
    expect((await backupCheck([run(3, 30, { backupKey: "exports/2026-12-10/a.json" })], env.BACKUPS, NOW)).level).toBe("red");
  });
});

describe("ranking check", () => {
  const snap = async (h: number, n: number) => db.batch(Array.from({ length: n }, (_, i) =>
    db.prepare("INSERT INTO market_snapshots (taken_at, cmc_id, symbol, name, rank) VALUES (?, ?, 'T', 'T', ?)").bind(hoursAgo(h), String(i), i + 1)));
  it("is green when fresh and full, amber when a day late or short, red when two days late or absent", async () => {
    expect((await rankingCheck(db, NOW)).level).toBe("red");
    await snap(60, 500); expect((await rankingCheck(db, NOW)).level).toBe("red");
    await snap(30, 500); expect((await rankingCheck(db, NOW)).level).toBe("amber");
    await snap(1.5, 300);
    const short = await rankingCheck(db, NOW);
    expect(short.level).toBe("amber"); expect(short.reason).toMatch(/only 300 tokens/);
    await snap(1, 500); expect((await rankingCheck(db, NOW)).level).toBe("green");
  });
});

describe("returned tokens check", () => {
  const returned = async (ticker: string, daysAgo: number) => {
    await db.prepare("INSERT OR IGNORE INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'NATIVE')").bind(`A-${ticker}`, ticker, ticker).run();
    await db.prepare("INSERT INTO questions (id, asset_id, question, answer, answered_at, applied) VALUES (?, ?, 'Returned by the Scholar: redraft this token following the answer.', 'fix', ?, 0)")
      .bind(`Q-${ticker}`, `A-${ticker}`, hoursAgo(daysAgo * 24)).run();
  };
  it("names tokens waiting over 2 days (amber) and over 4 days (red); a new draft clears them", async () => {
    expect((await redraftCheck(db, NOW)).reason).toBe("None waiting.");
    await returned("LEO", 1);
    expect((await redraftCheck(db, NOW)).level).toBe("green");
    await returned("RSR", 3);
    const amber = await redraftCheck(db, NOW);
    expect(amber.level).toBe("amber");
    expect(amber.reason).toBe("1 returned or reopened token has waited over 2 days with no new draft: RSR.");
    await returned("GALA", 5);
    expect((await redraftCheck(db, NOW)).level).toBe("red");
    await db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')").run();
    for (const t of ["RSR", "GALA"])
      await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', 'Halal', 'H1', ?)").bind(`R-${t}`, `A-${t}`, hoursAgo(1)).run();
    expect((await redraftCheck(db, NOW)).level).toBe("green");
  });
});

describe("the whole check", () => {
  it("takes the worst level, saves the result, and the desk view turns amber when the check itself is stale", async () => {
    expect(worst(["green", "amber", "green"])).toBe("amber");
    expect(worst(["amber", "red"])).toBe("red");
    const h = await runHealth({ DB: db, BACKUPS: env.BACKUPS }, NOW);
    expect(h.checks.map((c) => c.id)).toEqual(["analyst", "job", "backup", "ranking", "redrafts", "lists", "draftcheck", "data", "usage"]);
    expect(h.level).toBe("red");
    await saveHealth(db, h);
    expect(await latestHealth(db)).toEqual(h);
    expect(asShown(h, NOW)).toEqual(h);
    const later = asShown(h, new Date(NOW.getTime() + 30 * 3600_000));
    expect(later.checks[0]).toMatchObject({ id: "checker", level: "amber" });
    const none = asShown(null, NOW);
    expect(none.level).toBe("amber");
    expect(none.checks[0].reason).toMatch(/No daily check has run yet/);
  });

  it("is all green the morning after a good night", async () => {
    await db.batch(["analyst_seen", "analyst_read"].map((k) => db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind(k, new Date(Date.now() - 6 * 3600_000).toISOString())));
    const listings = Array.from({ length: 500 }, (_, i) => ({ id: i + 1, symbol: `T${i}`, name: `T${i}`, cmc_rank: i + 1 }));
    await runDaily({ DB: db, BACKUPS: env.BACKUPS } as any, { listings: async () => listings, writeRegister: async () => {} });
    await importCatalog(db, catalogFixture as any);
    await runQuality(db);
    // After a good night the Checker has looked at every draft (those left by the tests above included).
    await db.prepare("INSERT OR IGNORE INTO draft_checks (ruling_id, asset_id, verdict, summary, problems, opened, at) SELECT id, asset_id, 'passed', 'ok', '[]', '[]', created_at FROM rulings").run();
    const quiet = async () => Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 40_000, rowsWritten: 900 }, dimensions: { date: "2026-12-09" } }], d1StorageAdaptiveGroups: [] }] } } });
    const h = await runHealth({ DB: db, BACKUPS: env.BACKUPS, CF_ACCOUNT_ID: "acct", CF_ANALYTICS_TOKEN: "tok" }, new Date(Date.now() + 90 * 60_000), { fetch: quiet });
    expect(h.checks.filter((c) => c.level !== "green")).toEqual([]);
    expect(h.level).toBe("green");
  });

  it("a check that throws is shown red instead of stopping the others", async () => {
    const broken = { prepare: () => { throw new Error("D1 down"); }, batch: async () => [] } as unknown as D1Database;
    await expect(runHealth({ DB: broken }, NOW)).rejects.toThrow(); // the run list itself needs the database
    const h = await runHealth({ DB: db, BACKUPS: { head: async () => { throw new Error("R2 down"); } } as unknown as R2Bucket }, NOW);
    expect(h.checks.find((c) => c.id === "backup")?.level).toBe("red");
  });

  it("the 08:47 Dubai cron runs the check and saves it", async () => {
    const waits: Promise<unknown>[] = [];
    await worker.scheduled({ cron: HEALTH_CRON, scheduledTime: NOW.getTime(), noRetry() {} } as ScheduledController, env as any,
      { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} } as unknown as ExecutionContext);
    await Promise.all(waits);
    const saved = await latestHealth(db);
    expect(saved?.checks).toHaveLength(9);
    const daily = await db.prepare("SELECT COUNT(*) AS n FROM job_runs WHERE job = 'daily'").first<{ n: number }>();
    expect(daily?.n).toBe(0);
  });
});

describe("public status page", () => {
  it("shows levels and check names only, the previous level, and turns red when the daily check is two days late", async () => {
    const { app } = await import("../src/index");
    let res = await app.request("/health/status", {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ level: "amber", checkedAt: null, previousLevel: null, checks: [{ check: "Daily check", level: "amber" }] });

    const red = await runHealth({ DB: db, BACKUPS: env.BACKUPS }, new Date());
    await saveHealth(db, red);
    await saveHealth(db, { ...red, level: "green", checks: red.checks.map((c) => ({ ...c, level: "green" as const })) });
    const body = await (await app.request("/health/status", {}, env)).json<any>();
    expect(body.level).toBe("green");
    expect(body.previousLevel).toBe("red");
    expect(body.checks).toHaveLength(9);
    expect(Object.keys(body.checks[0]).sort()).toEqual(["check", "level"]);
    expect(JSON.stringify(body)).not.toMatch(/reason|Last|hours|error/i);

    const late = asShown(red, new Date(Date.parse(red.checkedAt) + 51 * 3600_000));
    expect(late.checks[0]).toMatchObject({ id: "checker", level: "red" });
  });
});
