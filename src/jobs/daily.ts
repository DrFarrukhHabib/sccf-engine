import { fetchListings, type Listing } from "../market/cmc";
import { sheetWriter } from "./sheets";
import { fastLane } from "../waves";

const now = () => new Date().toISOString();
const SIGNED = "s.role IN ('approved', 'standing')";

/** Assets whose next review falls within 30 days; each is queued once per review date. */
export async function dueReReviews(db: D1Database) {
  const { results } = await db
    .prepare("SELECT id, name, ticker, class, next_review FROM assets WHERE next_review IS NOT NULL AND next_review <= date('now', '+30 days') ORDER BY next_review, id")
    .all<{ id: string; name: string; ticker: string; class: string; next_review: string }>();
  if (results.length)
    await db.batch(results.map((a) =>
      db.prepare("INSERT OR IGNORE INTO requests (id, type, asset_id, text, at) VALUES (?, 're-review', ?, ?, ?)")
        .bind(`re-review-${a.id}-${a.next_review}`, a.id, `Re-review due ${a.next_review}`, now())));
  return results;
}

/** Records the nightly ranking. Returns the symbols now in the fast lane (top 100 for 7 nights running, outside the newest wave, not yet reviewed). */
export async function recordSnapshot(db: D1Database, listings: Listing[], at = now()): Promise<string[]> {
  for (let i = 0; i < listings.length; i += 50)
    await db.batch(listings.slice(i, i + 50).map((l) =>
      db.prepare("INSERT INTO market_snapshots (taken_at, cmc_id, symbol, name, rank) VALUES (?, ?, ?, ?, ?)").bind(at, String(l.id), l.symbol, l.name, l.cmc_rank)));
  return (await fastLane(db)).map((t) => t.symbol);
}

/** Nightly rankings kept. The fast lane needs the last 7 (FAST_LANE_NIGHTS); waves keep their own copy of their list. */
export const SNAPSHOT_NIGHTS = 14;

/** Deletes every ranking older than the newest SNAPSHOT_NIGHTS. Returns the number of rows deleted. */
export async function pruneSnapshots(db: D1Database, keep = SNAPSHOT_NIGHTS): Promise<number> {
  const r = await db.prepare(
    "DELETE FROM market_snapshots WHERE taken_at NOT IN (SELECT DISTINCT taken_at FROM market_snapshots ORDER BY taken_at DESC LIMIT ?)",
  ).bind(keep).run();
  return r.meta.changes ?? 0;
}

/** Writes the current approved ruling of every asset through `write`. Returns the row count. */
export async function syncRegister(db: D1Database, write: (rows: unknown[][]) => Promise<void>): Promise<number> {
  const { results } = await db.prepare(
    `SELECT a.id, a.name, a.ticker, r.status, r.code, p.usage_line, substr(s.at, 1, 10) AS approved
     FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND ${SIGNED}
     JOIN assets a ON a.id = r.asset_id LEFT JOIN public_fields p ON p.ruling_id = r.id
     WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
       AND s.at = (SELECT MAX(s2.at) FROM rulings r2 JOIN signatures s2 ON s2.ruling_id = r2.id AND s2.role IN ('approved','standing') WHERE r2.asset_id = a.id)
     ORDER BY a.id`,
  ).all<Record<string, unknown>>();
  const rows = results.map((r) => [r.id, r.name, r.ticker, r.status, r.code, r.usage_line ?? "", r.approved]);
  await write(rows);
  return rows.length;
}

export interface Dump { version: "1"; exportedAt: string; tables: Record<string, Record<string, unknown>[]> }

async function tableNames(db: D1Database): Promise<string[]> {
  const { results } = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name",
  ).all<{ name: string }>();
  return results.map((r) => r.name);
}

/** Every engine table, every row. One batched call, so the export uses two of the 50 queries a free-plan run may make. */
export async function exportAll(db: D1Database): Promise<Dump> {
  const names = await tableNames(db);
  const results = await db.batch<Record<string, unknown>>(names.map((t) => db.prepare(`SELECT * FROM "${t}"`)));
  const tables: Dump["tables"] = {};
  names.forEach((t, i) => { tables[t] = results[i].results; });
  return { version: "1", exportedAt: now(), tables };
}

/** Loads a dump into a database that has the schema but no rows. Foreign keys are checked at commit. */
export async function restoreExport(db: D1Database, dump: Dump): Promise<void> {
  const names = await tableNames(db);
  for (const t of names) {
    const n = await db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).first<{ n: number }>();
    if (n!.n > 0) throw new Error(`Target database is not empty (${t})`);
  }
  const stmts: D1PreparedStatement[] = [db.prepare("PRAGMA defer_foreign_keys = on")];
  for (const [t, rows] of Object.entries(dump.tables)) {
    if (!names.includes(t)) throw new Error(`Unknown table ${t} in the export`);
    for (const row of rows) {
      const cols = Object.keys(row);
      stmts.push(db.prepare(`INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
        .bind(...cols.map((c) => row[c] as string | number | null)));
    }
  }
  await db.batch(stmts);
}

/** Backups older than this many days are deleted (Scholar's decision of 10 Dec 2026). */
export const BACKUP_DAYS = 90;

/**
 * Deletes backup files whose date (from the key, exports/YYYY-MM-DD/...) is more than `days` days before `today`.
 * Never deletes the newest 30 files, whatever their date. Returns the number of files deleted.
 */
export async function pruneBackups(bucket: R2Bucket, today = new Date(), days = BACKUP_DAYS): Promise<number> {
  const cutoff = new Date(today.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const keys: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const listed = await bucket.list({ prefix: "exports/", cursor, limit: 1000 });
    keys.push(...listed.objects.map((o) => o.key));
    if (!listed.truncated) break;
    cursor = listed.cursor;
  }
  const dated = keys.map((k) => ({ k, day: /^exports\/(\d{4}-\d{2}-\d{2})\//.exec(k)?.[1] })).filter((x) => x.day) as { k: string; day: string }[];
  dated.sort((a, b) => (a.k < b.k ? 1 : -1));
  const old = dated.slice(30).filter((x) => x.day < cutoff).map((x) => x.k);
  for (let i = 0; i < old.length; i += 1000) await bucket.delete(old.slice(i, i + 1000));
  return old.length;
}

export interface JobEnv {
  DB: D1Database; BACKUPS?: R2Bucket; CMC_API_KEY?: string;
  GOOGLE_SA_JSON?: string; REGISTER_SHEET_ID?: string; REGISTER_TAB?: string;
}
export interface JobDeps { listings?: () => Promise<Listing[]>; writeRegister?: (rows: unknown[][]) => Promise<void> }

/** Runs kept in job_runs. */
export const RUNS_KEPT = 90;

export interface DailyReport {
  runId: number | null; due: number; fastLane: number; registerRows: number; prunedSnapshots: number; prunedBackups: number;
  backupKey: string; backupBytes: number; errors: string[];
}

/**
 * The daily cron. Each step, the backup included, runs on its own: a failure is reported and the next step still runs.
 * The run is recorded in job_runs when it starts and again when it ends, so a run that never finishes stays visible.
 */
export async function runDaily(env: JobEnv, deps: JobDeps = {}): Promise<DailyReport> {
  const report: DailyReport = { runId: null, due: 0, fastLane: 0, registerRows: 0, prunedSnapshots: 0, prunedBackups: 0, backupKey: "", backupBytes: 0, errors: [] };
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); } catch (e) { report.errors.push(`${name}: ${(e as Error).message}`); }
  };
  await step("run record", async () => {
    const row = await env.DB.prepare("INSERT INTO job_runs (job, started_at) VALUES ('daily', ?) RETURNING id").bind(now()).first<{ id: number }>();
    report.runId = row?.id ?? null;
  });
  await step("re-reviews", async () => { report.due = (await dueReReviews(env.DB)).length; });
  const listings = deps.listings ?? (env.CMC_API_KEY ? () => fetchListings(env.CMC_API_KEY!, 500) : undefined);
  if (listings) await step("listings", async () => { report.fastLane = (await recordSnapshot(env.DB, await listings())).length; });
  else report.errors.push("listings: no CoinMarketCap key is configured");
  await step("prune rankings", async () => { report.prunedSnapshots = await pruneSnapshots(env.DB); });
  const write = deps.writeRegister ??
    (env.GOOGLE_SA_JSON && env.REGISTER_SHEET_ID ? sheetWriter(env.GOOGLE_SA_JSON, env.REGISTER_SHEET_ID, env.REGISTER_TAB ?? "Engine sync") : undefined);
  if (write) await step("register", async () => { report.registerRows = await syncRegister(env.DB, write); });
  await step("backup", async () => {
    if (!env.BACKUPS) throw new Error("no BACKUPS bucket is bound");
    const dump = await exportAll(env.DB);
    const body = JSON.stringify(dump);
    const key = `exports/${dump.exportedAt.slice(0, 10)}/${dump.exportedAt}.json`;
    const saved = await env.BACKUPS.put(key, body, { httpMetadata: { contentType: "application/json" } });
    report.backupKey = key;
    report.backupBytes = saved?.size ?? body.length;
  });
  // Old backups go only after tonight's backup is safely written.
  if (env.BACKUPS && report.backupKey) await step("old backups", async () => { report.prunedBackups = await pruneBackups(env.BACKUPS!); });
  await step("run record", async () => {
    if (report.runId === null) return;
    await env.DB.batch([
      env.DB.prepare("UPDATE job_runs SET finished_at = ?, ok = ?, report = ? WHERE id = ?")
        .bind(now(), report.errors.length ? 0 : 1, JSON.stringify(report), report.runId),
      env.DB.prepare("DELETE FROM job_runs WHERE job = 'daily' AND id NOT IN (SELECT id FROM job_runs WHERE job = 'daily' ORDER BY id DESC LIMIT ?)").bind(RUNS_KEPT),
    ]);
  });
  return report;
}
