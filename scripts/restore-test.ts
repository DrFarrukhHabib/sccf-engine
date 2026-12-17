// Restore test (launch checklist stage 3). Run by .github/workflows/restore-test.yml; see docs/restore.md.
//
// Downloads one nightly backup from R2, restores it into the spare database "sccf-restore-test"
// (created here with the migrations only, never the catalog), compares every table and row with the backup,
// writes a report, and deletes the spare database. The live database "sccf" is never named in any command:
// every command runs against a separate settings file that holds only the spare database, and every step that
// changes a database checks the target first (src/restore/guard.ts).
//
// Settings (environment):
//   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID  required for a real run (never printed)
//   BACKUP_DATE      YYYY-MM-DD; empty = newest backup from today or yesterday (UTC)
//   KEEP_DATABASE    "true" keeps the spare database afterwards
//   MAX_WRITES       stop before importing if the estimated writes are above this (default 60000)
//   RESTORE_LOCAL=1 with BACKUP_FILE=path  rehearse everything on this computer (no Cloudflare)

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Dump } from "../src/jobs/daily";
import { assertSafeTarget, backupDays, liveDatabase, newestBackup, RESTORE_DB_NAME, type DatabaseRef } from "../src/restore/guard";
import { compareRestore, dumpToSql, engineTables, estimateWrites, formatReport, keepNewestRankings, RANKINGS_TABLE, rowKey, type SchemaRow } from "../src/restore/plan";

const ROOT = resolve(import.meta.dirname, "..");
const BUCKET = "sccf-backups";
const LOCAL = process.env.RESTORE_LOCAL === "1";
const KEEP = process.env.KEEP_DATABASE === "true";
const MAX_WRITES = Number(process.env.MAX_WRITES || 60_000);
const WORK = mkdtempSync(join(tmpdir(), "restore-test-"));
const live = liveDatabase(readFileSync(join(ROOT, "wrangler.toml"), "utf8"));
const summary: string[] = [];

const say = (line = "") => { console.log(line); summary.push(line); };
/** Text safe inside a Markdown table cell. */
const cell = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|");

/** Runs wrangler in the work folder, which has no settings file of its own: commands see only what we pass. */
function wrangler(args: string[]): string {
  try {
    return execFileSync(join(ROOT, "node_modules", ".bin", "wrangler"), args, {
      cwd: WORK, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    });
  } catch (e) {
    const out = String((e as { stdout?: string }).stdout ?? "").trim().slice(-1500);
    throw new Error(`wrangler ${args.slice(0, 2).join(" ")} failed${out ? `:\n${out}` : ""}`);
  }
}

/** The JSON part of wrangler's output (it may print notices first). */
function parseJson<T>(out: string): T {
  const at = out.search(/^[[{]/m);
  if (at < 0) throw new Error(`wrangler gave no JSON:\n${out.slice(0, 500)}`);
  return JSON.parse(out.slice(at)) as T;
}

let target: DatabaseRef = { name: RESTORE_DB_NAME, id: LOCAL ? "00000000-0000-4000-8000-000000000000" : "" };
let config = "";

function checkTarget() { assertSafeTarget(target, live); }

function where(): string[] {
  return LOCAL ? ["--local", "--persist-to", join(WORK, "state")] : ["--remote"];
}

function writeConfig() {
  checkTarget();
  config = join(WORK, "restore-test.wrangler.json");
  writeFileSync(config, JSON.stringify({
    name: "sccf-restore-test", compatibility_date: "2026-11-01",
    d1_databases: [{ binding: "DB", database_name: target.name, database_id: target.id, migrations_dir: join(ROOT, "migrations") }],
  }, null, 2));
}

function query<T = Record<string, unknown>>(sql: string): T[] {
  checkTarget();
  const out = parseJson<{ results: T[] }[]>(wrangler(["d1", "execute", target.name, ...where(), "--json", "--command", sql, "-c", config]));
  return out.flatMap((r) => r.results ?? []);
}

async function cloudflare<T>(path: string): Promise<T> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}${path}`, {
    headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` },
  });
  const body = await res.json() as { success: boolean; errors?: { message: string }[] } & T;
  if (!res.ok || !body.success) throw new Error(`Cloudflare API ${path.split("?")[0]}: ${res.status} ${body.errors?.map((e) => e.message).join("; ") ?? ""}`);
  return body;
}

/** Backup keys in the given day folders. */
async function listBackups(days: string[]): Promise<{ key: string; size: number }[]> {
  const found: { key: string; size: number }[] = [];
  for (const day of days) {
    let cursor = "";
    for (let page = 0; page < 20; page++) {
      const q = new URLSearchParams({ prefix: `exports/${day}/`, per_page: "1000", ...(cursor ? { cursor } : {}) });
      const body = await cloudflare<{ result: unknown; result_info?: { cursor?: string; is_truncated?: boolean } }>(`/r2/buckets/${BUCKET}/objects?${q}`);
      const list = (Array.isArray(body.result) ? body.result : (body.result as { objects?: unknown[] })?.objects ?? []) as { key: string; size: number }[];
      found.push(...list);
      cursor = body.result_info?.cursor ?? "";
      if (!body.result_info?.is_truncated || !cursor) break;
    }
  }
  return found;
}

function spareDatabases(): DatabaseRef[] {
  const list = parseJson<{ uuid: string; name: string }[]>(wrangler(["d1", "list", "--json"]));
  return list.filter((d) => d.name === RESTORE_DB_NAME).map((d) => ({ name: d.name, id: d.uuid }));
}

function deleteSpare(ref: DatabaseRef) {
  assertSafeTarget(ref, live);
  wrangler(["d1", "delete", ref.name, "-y"]);
}

async function main(): Promise<boolean> {
  say(`# Restore test, ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`);
  say();
  if (!LOCAL && (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID))
    throw new Error("The secrets CF_RESTORE_TOKEN and CF_ACCOUNT_ID are not set in GitHub (see docs/restore.md).");

  // 1. The backup.
  let dumpText: string;
  if (LOCAL) {
    dumpText = readFileSync(process.env.BACKUP_FILE!, "utf8");
    say(`Backup: local file ${process.env.BACKUP_FILE}`);
  } else {
    const days = backupDays(process.env.BACKUP_DATE || undefined);
    const files = await listBackups(days);
    const key = newestBackup(files.map((f) => f.key));
    if (!key) throw new Error(`No backup found in ${days.map((d) => `exports/${d}/`).join(" or ")}.`);
    const file = join(WORK, "backup.json");
    wrangler(["r2", "object", "get", `${BUCKET}/${key}`, "--remote", "--file", file]);
    dumpText = readFileSync(file, "utf8");
    say(`Backup: \`${key}\` (${(Buffer.byteLength(dumpText) / 1e6).toFixed(1)} MB)`);
  }
  const full = JSON.parse(dumpText) as Dump;
  say(`Exported at: ${full.exportedAt}`);
  // Only the newest night of market rankings is restored (the Scholar's decision, 17 December 2026).
  const { dump, rankings } = keepNewestRankings(full);
  say(`Market rankings: ${rankings.inBackup} rows over ${rankings.nights} nights in the backup; restoring the newest night only ` +
    `(${rankings.keptNight ?? "none"}, ${rankings.kept} rows). The engine fetches a new ranking every night; the fast track resumes after 7 nights.`);

  // 2. The spare database: a leftover from an earlier run is removed, then a fresh one is made.
  if (!LOCAL) {
    for (const old of spareDatabases()) { say(`Removing a leftover spare database from an earlier run (${old.id}).`); deleteSpare(old); }
    wrangler(["d1", "create", RESTORE_DB_NAME]);
    const made = spareDatabases();
    if (made.length !== 1) throw new Error(`Expected one "${RESTORE_DB_NAME}" after creating it, found ${made.length}.`);
    target = made[0];
  }
  writeConfig();
  say(`Spare database: ${target.name} (${LOCAL ? "local rehearsal" : target.id}). Live database "${live.name}" not touched.`);

  try {
    // 3. Migrations only, no catalog (code-review item 18), then prove it is empty.
    checkTarget();
    wrangler(["d1", "migrations", "apply", target.name, ...where(), "-c", config]);
    const schema = query<SchemaRow>("SELECT type, name, tbl_name, sql FROM sqlite_master");
    const tables = engineTables(schema);
    const counts = query<Record<string, number>>(`SELECT ${tables.map((t) => `(SELECT COUNT(*) FROM "${t}") AS "${t}"`).join(", ")}`)[0] ?? {};
    const filled = tables.filter((t) => counts[t] !== 0);
    if (filled.length) throw new Error(`The spare database is not empty after the migrations (${filled.join(", ")}).`);
    say(`Migrations applied; ${tables.length} tables, all empty.`);

    // 4. Size check against the free plan's 100,000 writes a day, then the import.
    const { rows, writes } = estimateWrites(dump, schema);
    say(`Backup holds ${rows} rows; the import will use about ${writes} of the day's 100,000 free writes (limit set: ${MAX_WRITES}).`);
    if (writes > MAX_WRITES) throw new Error(`Stopped before importing: about ${writes} writes is above the limit of ${MAX_WRITES}. Run again with a higher "max_writes" just after 00:00 UTC if the day's budget allows.`);
    const sqlFile = join(WORK, "restore.sql");
    writeFileSync(sqlFile, dumpToSql(dump, schema));
    checkTarget();
    const started = Date.now();
    wrangler(["d1", "execute", target.name, ...where(), "--file", sqlFile, "-y", "-c", config]);
    say(`Imported in ${((Date.now() - started) / 1000).toFixed(0)} s.`);

    // 5. Read everything back and compare.
    const restored: Record<string, Record<string, unknown>[]> = {};
    for (const t of tables) {
      restored[t] = [];
      for (let offset = 0; ; offset += 5000) {
        const page = query(`SELECT * FROM "${t}" ORDER BY rowid LIMIT 5000 OFFSET ${offset}`);
        restored[t].push(...page);
        if (page.length < 5000) break;
      }
    }
    const report = compareRestore(dump, tables, restored, { [RANKINGS_TABLE]: rankings.inBackup - rankings.kept });
    say();
    say(formatReport(report, "Every table and row"));

    // 6. Spot checks: the oldest, a middle and the newest ruling, with their signatures and events.
    say("## Spot checks");
    say();
    const rulings = [...(dump.tables.rulings ?? [])].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const picks = [...new Set([rulings[0], rulings[Math.floor(rulings.length / 2)], rulings.at(-1)])].filter(Boolean) as Record<string, unknown>[];
    let spotOk = true;
    say("| Ruling | Token | Status | Code | Created | Ruling matches | Signatures (backup / restored) | Events (backup / restored) |");
    say("| --- | --- | --- | --- | --- | --- | ---: | ---: |");
    for (const r of picks) {
      const id = r.id;
      const same = (t: string) => {
        const a = (dump.tables[t] ?? []).filter((x) => x.ruling_id === id).map((x) => rowKey(x)).sort();
        const cols = (dump.tables[t] ?? [])[0] ? Object.keys(dump.tables[t][0]) : [];
        const b = restored[t].filter((x) => x.ruling_id === id).map((x) => rowKey(x, cols)).sort();
        return { a: a.length, b: b.length, ok: JSON.stringify(a) === JSON.stringify(b) };
      };
      const back = restored.rulings.find((x) => x.id === id);
      const cols = Object.keys(r);
      const rulingOk = !!back && rowKey(back, cols) === rowKey(r, cols);
      const s = same("signatures"), e = same("events");
      spotOk &&= rulingOk && s.ok && e.ok;
      const asset = (dump.tables.assets ?? []).find((a) => a.id === r.asset_id);
      say(`| ${cell(id)} | ${cell(asset ? `${asset.name} (${asset.ticker})` : r.asset_id)} | ${cell(r.status)} | ${cell(r.code)} | ${String(r.created_at).slice(0, 10)} | ${rulingOk ? "yes" : "**NO**"} | ${s.a} / ${s.b}${s.ok ? "" : " **NO**"} | ${e.a} / ${e.b}${e.ok ? "" : " **NO**"} |`);
    }
    const approved = query<{ n: number }>(
      "SELECT COUNT(DISTINCT r.asset_id) AS n FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')")[0]?.n ?? 0;
    say();
    say(`Tokens with at least one approved ruling in the restored database: **${approved}**. Compare with the Approved tab on the desk ` +
      "on the backup's date; it can be slightly lower there, because withdrawn or returned rulings are not shown as approved.");
    say();
    const ok = report.ok && spotOk;
    say(ok ? "## Overall: PASSED" : "## Overall: FAILED");
    return ok;
  } finally {
    if (LOCAL) { /* nothing to delete */ }
    else if (KEEP) say(`\nThe spare database "${target.name}" was kept, as asked. Delete it when done (docs/restore.md).`);
    else {
      try { deleteSpare(target); say(`\nSpare database "${target.name}" deleted.`); }
      catch (e) { say(`\n**Could not delete the spare database "${target.name}": ${(e as Error).message}** Delete it in the Cloudflare dashboard (docs/restore.md).`); }
    }
  }
}

let ok = false;
try { ok = await main(); }
catch (e) { say(`\n**Restore test stopped:** ${(e as Error).message}`); }
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
process.exit(ok ? 0 : 1);
