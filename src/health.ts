/**
 * The engine's daily self-check (launch checklist stage 2, agreed with the Scholar on 10 December 2026).
 * Runs on its own cron 90 minutes after the nightly job, so it can report that job even when the job crashed.
 * Each check is green, amber or red with one plain line of reason; the result is stored in job_runs (job = 'health').
 */
import { REDRAFTS_SQL } from "./routes/analyst";
import { dubaiTime } from "./schedule";
import { usageCheck, type Fetch } from "./usage";

export type Level = "green" | "amber" | "red";
export interface Check { id: string; label: string; level: Level; reason: string }
export interface Health { level: Level; checkedAt: string; checks: Check[] }

const HOUR = 3600_000;
/** A daily event is on time if it happened within this many hours (one day plus slack for a late run). */
export const ON_TIME_HOURS = 26;
/** Missed twice. */
export const LATE_HOURS = 50;
/** Returned or reopened tokens: amber after 2 days with no new draft, red after 4. */
export const STUCK_AMBER_DAYS = 2;
export const STUCK_RED_DAYS = 4;
/** A ranking should hold about 500 tokens. */
export const RANKING_MIN_ROWS = 450;
/** A backup less than half the size of the previous one may mean lost data. */
export const BACKUP_MIN_RATIO = 0.5;
/** Health records kept in job_runs. */
export const HEALTH_KEPT = 90;

const ORDER: Record<Level, number> = { green: 0, amber: 1, red: 2 };
export const worst = (levels: Level[]): Level => levels.reduce<Level>((w, l) => (ORDER[l] > ORDER[w] ? l : w), "green");

const hoursSince = (iso: string, now: Date) => (now.getTime() - Date.parse(iso)) / HOUR;
const ago = (iso: string, now: Date) => {
  const h = hoursSince(iso, now);
  return h < 48 ? `${Math.max(0, Math.round(h))} hours ago` : `${Math.floor(h / 24)} days ago`;
};
const megabytes = (n: number) => `${(n / 1_000_000).toFixed(1)} MB`;

export interface HealthEnv { DB: D1Database; BACKUPS?: R2Bucket; CF_ACCOUNT_ID?: string; CF_ANALYTICS_TOKEN?: string }

export async function analystCheck(db: D1Database, now: Date): Promise<Check> {
  const base = { id: "analyst", label: "AI Analyst" };
  const { results } = await db.prepare("SELECT key, value FROM meta WHERE key IN ('analyst_seen', 'analyst_read')").all<{ key: string; value: string }>();
  const seen = results.find((r) => r.key === "analyst_seen")?.value;
  const read = results.find((r) => r.key === "analyst_read")?.value;
  if (!seen) return { ...base, level: "red", reason: "Has never checked in." };
  const h = hoursSince(seen, now);
  if (h > ON_TIME_HOURS)
    return { ...base, level: h <= LATE_HOURS ? "amber" : "red",
      reason: `Last checked in ${ago(seen, now)} (${dubaiTime(seen)} Dubai)${h <= LATE_HOURS ? ": one run missed." : ": two or more runs missed."}` };
  // It is submitting work, but its reads (work list, answers) have not reached the engine: it may be working from an old list.
  if (!read || hoursSince(read, now) > ON_TIME_HOURS)
    return { ...base, level: "amber",
      reason: `Checked in ${ago(seen, now)}, but its reads of the work list and answers ${read ? `last reached the engine ${ago(read, now)}` : "have never reached the engine"}: it may be working from an old list.` };
  return { ...base, level: "green", reason: `Checked in ${ago(seen, now)}.` };
}

interface RunRow { id: number; started_at: string; finished_at: string | null; ok: number | null; report: string | null }
interface DailyReportLike { backupKey?: string; backupBytes?: number; errors?: string[] }
const parse = (r: RunRow | null | undefined): DailyReportLike => { try { return r?.report ? JSON.parse(r.report) : {}; } catch { return {}; } };

export async function jobCheck(last: RunRow | null, now: Date): Promise<Check> {
  const base = { id: "job", label: "Nightly job" };
  if (!last || hoursSince(last.started_at, now) > ON_TIME_HOURS)
    return { ...base, level: "red", reason: last ? `Has not run since ${dubaiTime(last.started_at)} Dubai.` : "No run has been recorded." };
  if (!last.finished_at) return { ...base, level: "red", reason: `Started at ${dubaiTime(last.started_at)} Dubai and did not finish.` };
  // The backup has its own check, so its errors are not repeated here.
  const errors = (parse(last).errors ?? []).filter((e) => !e.startsWith("backup:"));
  if (errors.length) return { ...base, level: "amber", reason: `Last night's job had a problem: ${errors.join("; ")}.` };
  return { ...base, level: "green", reason: `Ran at ${dubaiTime(last.started_at)} Dubai.` };
}

export async function backupCheck(runs: RunRow[], bucket: R2Bucket | undefined, now: Date): Promise<Check> {
  const base = { id: "backup", label: "Nightly backup" };
  if (!bucket) return { ...base, level: "red", reason: "No backup bucket is connected to the engine." };
  const withBackup = runs.filter((r) => parse(r).backupKey);
  const latest = withBackup[0];
  if (!latest || hoursSince(latest.started_at, now) > ON_TIME_HOURS) {
    const why = (parse(runs[0]).errors ?? []).find((e) => e.startsWith("backup:"));
    return { ...base, level: "red", reason: `No backup in the last day${latest ? ` (last one ${ago(latest.started_at, now)})` : ""}${why ? `. Last error: ${why.slice(8).trim()}` : ""}.` };
  }
  const key = parse(latest).backupKey!;
  const obj = await bucket.head(key);
  if (!obj) return { ...base, level: "red", reason: "Last night's backup file is missing from storage." };
  const previous = withBackup[1] ? parse(withBackup[1]).backupBytes ?? 0 : 0;
  if (previous > 0 && obj.size < previous * BACKUP_MIN_RATIO)
    return { ...base, level: "amber", reason: `Last night's backup is ${megabytes(obj.size)}, less than half the previous one (${megabytes(previous)}): data may have been lost.` };
  return { ...base, level: "green", reason: `Saved ${ago(latest.started_at, now)} (${megabytes(obj.size)}).` };
}

export async function rankingCheck(db: D1Database, now: Date): Promise<Check> {
  const base = { id: "ranking", label: "Market ranking" };
  const row = await db.prepare(
    "SELECT taken_at, COUNT(*) AS n FROM market_snapshots WHERE taken_at = (SELECT MAX(taken_at) FROM market_snapshots) GROUP BY taken_at",
  ).first<{ taken_at: string; n: number }>();
  if (!row) return { ...base, level: "red", reason: "None has been recorded." };
  const h = hoursSince(row.taken_at, now);
  if (h > LATE_HOURS) return { ...base, level: "red", reason: `Last updated ${ago(row.taken_at, now)}.` };
  if (h > ON_TIME_HOURS) return { ...base, level: "amber", reason: `Last updated ${ago(row.taken_at, now)}: one update missed.` };
  if (row.n < RANKING_MIN_ROWS) return { ...base, level: "amber", reason: `The latest one has only ${row.n} tokens (about 500 expected).` };
  return { ...base, level: "green", reason: `Updated ${ago(row.taken_at, now)} (${row.n} tokens).` };
}

export async function redraftCheck(db: D1Database, now: Date): Promise<Check> {
  const base = { id: "redrafts", label: "Returned tokens" };
  const { results } = await db.prepare(REDRAFTS_SQL).all<{ ticker: string; answeredAt: string }>();
  const days = (r: { answeredAt: string }) => hoursSince(r.answeredAt, now) / 24;
  const stuck = results.filter((r) => days(r) > STUCK_AMBER_DAYS);
  if (!stuck.length) return { ...base, level: "green", reason: results.length ? `${results.length} waiting, none for more than 2 days.` : "None waiting." };
  const level: Level = stuck.some((r) => days(r) > STUCK_RED_DAYS) ? "red" : "amber";
  const names = stuck.map((r) => r.ticker);
  const shown = names.length > 8 ? `${names.slice(0, 8).join(", ")} and ${names.length - 8} more` : names.join(", ");
  return { ...base, level,
    reason: `${stuck.length} returned or reopened ${stuck.length === 1 ? "token has" : "tokens have"} waited over ${level === "red" ? STUCK_RED_DAYS : STUCK_AMBER_DAYS} days with no new draft: ${shown}.` };
}

/** Runs every check. Uses about 7 database queries and one call to Cloudflare's analytics service. */
export async function runHealth(env: HealthEnv, now = new Date(), deps: { fetch?: Fetch } = {}): Promise<Health> {
  const { results: runs } = await env.DB.prepare(
    "SELECT id, started_at, finished_at, ok, report FROM job_runs WHERE job = 'daily' ORDER BY id DESC LIMIT 10",
  ).all<RunRow>();
  const settle = async (id: string, label: string, fn: () => Promise<Check>): Promise<Check> => {
    try { return await fn(); } catch (e) { return { id, label, level: "red", reason: `The check itself failed: ${(e as Error).message}` }; }
  };
  const checks: Check[] = [
    await settle("analyst", "AI Analyst", () => analystCheck(env.DB, now)),
    await settle("job", "Nightly job", () => jobCheck(runs[0] ?? null, now)),
    await settle("backup", "Nightly backup", () => backupCheck(runs, env.BACKUPS, now)),
    await settle("ranking", "Market ranking", () => rankingCheck(env.DB, now)),
    await settle("redrafts", "Returned tokens", () => redraftCheck(env.DB, now)),
    await settle("usage", "Database usage", () => usageCheck(env, now, deps.fetch)),
  ];
  return { level: worst(checks.map((c) => c.level)), checkedAt: now.toISOString(), checks };
}

/** Saves a result in job_runs (job = 'health') and keeps the newest HEALTH_KEPT. */
export async function saveHealth(db: D1Database, h: Health): Promise<void> {
  await db.batch([
    db.prepare("INSERT INTO job_runs (job, started_at, finished_at, ok, report) VALUES ('health', ?, ?, ?, ?)")
      .bind(h.checkedAt, h.checkedAt, h.level === "green" ? 1 : 0, JSON.stringify(h)),
    db.prepare("DELETE FROM job_runs WHERE job = 'health' AND id NOT IN (SELECT id FROM job_runs WHERE job = 'health' ORDER BY id DESC LIMIT ?)").bind(HEALTH_KEPT),
  ]);
}

/** The newest saved result, or null. One query. */
export async function latestHealth(db: D1Database): Promise<Health | null> {
  const row = await db.prepare("SELECT report FROM job_runs WHERE job = 'health' ORDER BY id DESC LIMIT 1").first<{ report: string }>();
  try { return row ? (JSON.parse(row.report) as Health) : null; } catch { return null; }
}

/**
 * What the desk and the public status page show: the saved result, with a line about the daily check itself when it
 * is late (amber after 26 hours, red after 50), because a stale green would hide that the checker stopped.
 */
export function asShown(h: Health | null, now = new Date()): Health {
  const self = (level: Level, reason: string): Check => ({ id: "checker", label: "Daily check", level, reason });
  if (!h) return { level: "amber", checkedAt: now.toISOString(), checks: [self("amber", "No daily check has run yet. Use “Check now”.")] };
  const h0 = hoursSince(h.checkedAt, now);
  if (h0 <= ON_TIME_HOURS) return h;
  const checks = [self(h0 > LATE_HOURS ? "red" : "amber", `Last ran ${ago(h.checkedAt, now)}; the results below may be out of date.`), ...h.checks];
  return { ...h, level: worst(checks.map((c) => c.level)), checks };
}

/** The two newest saved results (newest first). One query. */
export async function recentHealth(db: D1Database): Promise<Health[]> {
  const { results } = await db.prepare("SELECT report FROM job_runs WHERE job = 'health' ORDER BY id DESC LIMIT 2").all<{ report: string }>();
  return results.flatMap((r) => { try { return [JSON.parse(r.report) as Health]; } catch { return []; } });
}

/**
 * The public status page (GET /health/status), read by the alert task. Only levels and check names: the reasons can
 * name tokens and internal errors, so they stay on the desk.
 */
export function publicStatus(recent: Health[], now = new Date()) {
  const shown = asShown(recent[0] ?? null, now);
  return {
    level: shown.level,
    checkedAt: recent[0]?.checkedAt ?? null,
    previousLevel: recent[1]?.level ?? null,
    checks: shown.checks.map((c) => ({ check: c.label, level: c.level })),
  };
}
