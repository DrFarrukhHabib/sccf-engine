import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { dueReReviews, exportAll, pruneSnapshots, recordSnapshot, restoreExport, RUNS_KEPT, runDaily, SNAPSHOT_NIGHTS, syncRegister } from "../src/jobs/daily";

const db = env.DB;
const listings = [
  { id: 1, symbol: "BTC", name: "Bitcoin", cmc_rank: 1 },
  { id: 5426, symbol: "SOL", name: "Solana", cmc_rank: 5 },
  { id: 9999, symbol: "NEW", name: "Newcoin", cmc_rank: 80 },
];

beforeAll(async () => {
  await db.batch([
    db.prepare("INSERT INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')"),
    db.prepare("INSERT INTO assets (id, cmc_id, name, ticker, class, next_review) VALUES ('A-due', '5426', 'Solana', 'SOL', 'NATIVE', date('now', '+29 days'))"),
    db.prepare("INSERT INTO assets (id, cmc_id, name, ticker, class, next_review) VALUES ('A-late', '1', 'Bitcoin', 'BTC', 'NATIVE', date('now', '+31 days'))"),
    db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, deciding_check, prepared_at, created_at) VALUES ('R-1', 'A-due', '1.0', 'Halal', 'H1', 'High', 'NATIVE-4', '2026-11-15', '2026-11-15')"),
    db.prepare("INSERT INTO public_fields (ruling_id, what, usage_line, card_json) VALUES ('R-1', 'The coin of Solana.', 'Use it only in permissible activities.', '{\"statusLabel\":\"Halal\"}')"),
    db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES ('R-1', 'approved', 'Dr. Farrukh Habib', '2026-11-15T00:00:00Z')"),
    db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, supersedes, created_at) VALUES ('R-2', 'A-due', '1.0', 'Halal', 'H1', 'High', 'R-1', '2026-11-20')"),
    db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES ('A-due', 'R-1', 'Approval', '2026-11-15', 'ok')"),
  ]);
});

describe("daily jobs", () => {
  it("lists re-reviews due within 30 days and queues each once", async () => {
    expect((await dueReReviews(db)).map((a) => a.id)).toEqual(["A-due"]);
    await dueReReviews(db);
    const { results } = await db.prepare("SELECT asset_id, type FROM requests WHERE type = 're-review'").all();
    expect(results).toEqual([{ asset_id: "A-due", type: "re-review" }]);
  });

  it("records the nightly ranking without filing requests; a newcomer enters the fast lane only after 7 nights in the top 100", async () => {
    await db.batch([
      db.prepare("INSERT INTO waves (id, frozen_at, size, snapshot_at) VALUES (1, '2026-11-24', 2, '2026-11-24')"),
      db.prepare("INSERT INTO wave_items (wave, rank, cmc_id, symbol, name) VALUES (1, 1, '1', 'BTC', 'Bitcoin')"),
      db.prepare("INSERT INTO wave_items (wave, rank, cmc_id, symbol, name) VALUES (1, 2, '5426', 'SOL', 'Solana')"),
    ]);
    for (let night = 1; night <= 6; night++)
      expect(await recordSnapshot(db, listings, `2026-11-0${night}T03:17:00Z`)).toEqual([]);
    const blip = { id: 4242, symbol: "BLIP", name: "Blip", cmc_rank: 40 };
    expect(await recordSnapshot(db, [...listings, blip], "2026-11-07T03:17:00Z")).toEqual(["NEW"]);
    const n = await db.prepare("SELECT COUNT(*) AS n FROM requests WHERE type = 'new-listing'").first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("syncs approved rulings to the Asset Register through the given writer", async () => {
    let written: unknown[][] = [];
    const n = await syncRegister(db, async (rows) => { written = rows; });
    expect(n).toBe(1);
    expect(written).toEqual([["A-due", "Solana", "SOL", "Halal", "H1", "Use it only in permissible activities.", "2026-11-15"]]);
  });

  it("the export round-trips into an empty database", async () => {
    const dump = await exportAll(db);
    expect(dump.version).toBe("1");
    expect(Object.keys(dump.tables)).toContain("rulings");
    await restoreExport(env.RESTORE_DB, JSON.parse(JSON.stringify(dump)));
    for (const table of ["assets", "rulings", "signatures", "events", "requests", "public_fields", "criteria_versions"]) {
      const a = await db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
      const b = await env.RESTORE_DB.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
      expect(b.results, table).toEqual(a.results);
    }
    await expect(restoreExport(env.RESTORE_DB, dump)).rejects.toThrow(/not empty/);
  });

  it("runDaily writes the export to R2 and reports what it did", async () => {
    const report = await runDaily(
      { DB: db, BACKUPS: env.BACKUPS } as any,
      { listings: async () => listings, writeRegister: async () => {} },
    );
    expect(report).toMatchObject({ due: 1, fastLane: 1, registerRows: 1 });
    const obj = await env.BACKUPS.get(report.backupKey);
    expect(obj).not.toBeNull();
    expect(JSON.parse(await obj!.text()).tables.assets).toHaveLength(2);
  });

  it("a failing step does not stop the backup", async () => {
    const report = await runDaily(
      { DB: db, BACKUPS: env.BACKUPS } as any,
      { listings: async () => { throw new Error("CoinMarketCap down"); }, writeRegister: async () => {} },
    );
    expect(report.errors).toEqual(["listings: CoinMarketCap down"]);
    expect(await env.BACKUPS.get(report.backupKey)).not.toBeNull();
  });
});

it("runs without a backup bucket and says so", async () => {
  const report = await runDaily({ DB: db } as any, { listings: async () => [], writeRegister: async () => {} });
  expect(report.backupKey).toBe("");
  expect(report.errors).toContain("backup: no BACKUPS bucket is bound");
});

describe("daily job record and housekeeping (code review item 11)", () => {
  it("records each run in job_runs with its report, and marks a run with errors as not ok", async () => {
    const good = await runDaily({ DB: db, BACKUPS: env.BACKUPS } as any, { listings: async () => listings, writeRegister: async () => {} });
    expect(good.errors).toEqual([]);
    const row = await db.prepare("SELECT job, started_at, finished_at, ok, report FROM job_runs WHERE id = ?").bind(good.runId).first<any>();
    expect(row).toMatchObject({ job: "daily", ok: 1 });
    expect(row.finished_at >= row.started_at).toBe(true);
    expect(JSON.parse(row.report)).toMatchObject({ backupKey: good.backupKey, errors: [] });
    expect(good.backupBytes).toBeGreaterThan(0);

    const bad = await runDaily({ DB: db } as any, { listings: async () => listings, writeRegister: async () => {} });
    const badRow = await db.prepare("SELECT ok, report FROM job_runs WHERE id = ?").bind(bad.runId).first<any>();
    expect(badRow.ok).toBe(0);
    expect(JSON.parse(badRow.report).errors).toEqual(["backup: no BACKUPS bucket is bound"]);
  });

  it("a backup that fails is reported and the run is still finished", async () => {
    const broken = { put: async () => { throw new Error("R2 unavailable"); } } as unknown as R2Bucket;
    const report = await runDaily({ DB: db, BACKUPS: broken } as any, { listings: async () => listings, writeRegister: async () => {} });
    expect(report.errors).toEqual(["backup: R2 unavailable"]);
    expect(report.backupKey).toBe("");
    const row = await db.prepare("SELECT finished_at, ok FROM job_runs WHERE id = ?").bind(report.runId).first<any>();
    expect(row.ok).toBe(0);
    expect(row.finished_at).not.toBeNull();
  });

  it("says when no CoinMarketCap key is configured instead of skipping the ranking silently", async () => {
    const report = await runDaily({ DB: db, BACKUPS: env.BACKUPS } as any, { writeRegister: async () => {} });
    expect(report.errors).toContain("listings: no CoinMarketCap key is configured");
  });

  it("keeps only the newest 14 nightly rankings", async () => {
    for (let d = 1; d <= 20; d++)
      await recordSnapshot(db, listings, `2026-10-${String(d).padStart(2, "0")}T03:17:00Z`);
    const before = (await db.prepare("SELECT DISTINCT taken_at FROM market_snapshots ORDER BY taken_at DESC").all<{ taken_at: string }>()).results;
    expect(before.length).toBeGreaterThan(SNAPSHOT_NIGHTS);
    const deleted = await pruneSnapshots(db);
    const after = (await db.prepare("SELECT DISTINCT taken_at FROM market_snapshots ORDER BY taken_at DESC").all<{ taken_at: string }>()).results;
    expect(after).toEqual(before.slice(0, SNAPSHOT_NIGHTS));
    expect(deleted).toBe((before.length - SNAPSHOT_NIGHTS) * listings.length);
  });

  it("keeps only the newest 90 run records", async () => {
    await db.batch(Array.from({ length: 100 }, (_, i) =>
      db.prepare("INSERT INTO job_runs (job, started_at, finished_at, ok) VALUES ('daily', ?, ?, 1)").bind(`2026-01-01T00:00:${i}`, `2026-01-01T00:01:${i}`)));
    await runDaily({ DB: db, BACKUPS: env.BACKUPS } as any, { listings: async () => listings, writeRegister: async () => {} });
    const n = await db.prepare("SELECT COUNT(*) AS n FROM job_runs WHERE job = 'daily'").first<{ n: number }>();
    expect(n?.n).toBe(RUNS_KEPT);
  });
});
