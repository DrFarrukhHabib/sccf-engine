// Restore test (launch checklist stage 3): turns a nightly backup (see exportAll in ../jobs/daily) into a SQL file
// that `wrangler d1 execute --remote --file` can import, and checks a restored database against the backup.
// Nothing here talks to Cloudflare; scripts/restore-test.ts does that.

import type { Dump } from "../jobs/daily";

/** One row of sqlite_master. */
export interface SchemaRow { type: string; name: string; tbl_name: string; sql: string | null }

/** A foreign key: `column` of the table points at `target` in `table`. */
export interface Ref { column: string; table: string; target: string }

/** Tables the engine owns; SQLite's, Cloudflare's and the migration log are left out, as in exportAll. */
export function engineTables(schema: SchemaRow[]): string[] {
  return schema
    .filter((r) => r.type === "table" && !r.name.startsWith("sqlite_") && !r.name.startsWith("_cf_") && r.name !== "d1_migrations")
    .map((r) => r.name)
    .sort();
}

/** Removes -- and /* *\/ comments (SQLite keeps them in sqlite_master, and they may hold commas). */
export function stripComments(sql: string): string {
  let out = "", quote = "";
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) { out += c; if (c === quote) quote = ""; continue; }
    if (c === "'" || c === '"' || c === "`") { quote = c; out += c; continue; }
    if (c === "-" && sql[i + 1] === "-") { while (i < sql.length && sql[i] !== "\n") i++; out += "\n"; continue; }
    if (c === "/" && sql[i + 1] === "*") { const end = sql.indexOf("*/", i + 2); i = end < 0 ? sql.length : end + 1; out += " "; continue; }
    out += c;
  }
  return out;
}

/** Splits the body of a CREATE TABLE statement at top-level commas. */
function definitions(raw: string): string[] {
  const sql = stripComments(raw);
  const body = sql.slice(sql.indexOf("(") + 1, sql.lastIndexOf(")"));
  const parts: string[] = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) { if (c === quote) quote = ""; continue; }
    if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) { parts.push(body.slice(start, i)); start = i + 1; }
  }
  parts.push(body.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

const unquote = (s: string) => s.replace(/^["`[]|["`\]]$/g, "");

/** Foreign keys declared in a CREATE TABLE statement, column-level and table-level. */
export function references(sql: string): Ref[] {
  const refs: Ref[] = [];
  for (const def of definitions(sql)) {
    const target = /REFERENCES\s+("?[\w]+"?)\s*\(\s*("?[\w]+"?)\s*\)/i.exec(def);
    if (!target) continue;
    const fk = /^(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\s*\(\s*("?[\w]+"?)\s*\)/i.exec(def);
    const column = fk ? fk[1] : def.split(/\s+/)[0];
    refs.push({ column: unquote(column), table: unquote(target[1]), target: unquote(target[2]) });
  }
  return refs;
}

/** Engine tables ordered so that every table comes after the tables it points at. A cycle, if one ever appears, goes last. */
export function tableOrder(schema: SchemaRow[]): string[] {
  const tables = engineTables(schema);
  const deps = new Map<string, Set<string>>();
  for (const t of tables) {
    const sql = schema.find((r) => r.type === "table" && r.name === t)!.sql ?? "";
    deps.set(t, new Set(references(sql).map((r) => r.table).filter((x) => x !== t && tables.includes(x))));
  }
  const order: string[] = [];
  let progress = true;
  while (progress) {
    progress = false;
    for (const t of tables) {
      if (order.includes(t)) continue;
      if ([...deps.get(t)!].every((d) => order.includes(d))) { order.push(t); progress = true; }
    }
  }
  return [...order, ...tables.filter((t) => !order.includes(t))];
}

/** Orders rows so that a row pointing at another row of the same table (rulings.supersedes) comes after it. */
function selfOrdered(rows: Record<string, unknown>[], self: Ref[]): Record<string, unknown>[] {
  if (!self.length) return rows;
  const out: Record<string, unknown>[] = [];
  const placed = new Set<number>();
  const present = (ref: Ref, v: unknown) => rows.some((r) => r[ref.target] === v);
  const done = (ref: Ref, v: unknown) => out.some((r) => r[ref.target] === v);
  let progress = true;
  while (progress) {
    progress = false;
    rows.forEach((row, i) => {
      if (placed.has(i)) return;
      const ready = self.every((ref) => row[ref.column] == null || !present(ref, row[ref.column]) || done(ref, row[ref.column]));
      if (ready) { out.push(row); placed.add(i); progress = true; }
    });
  }
  rows.forEach((row, i) => { if (!placed.has(i)) out.push(row); });
  return out;
}

/** Largest single statement D1 accepts is 100 KB; stay under it with room to spare. */
export const MAX_STATEMENT_BYTES = 90_000;

/** A JSON value from the backup as a SQL literal. */
export function literal(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`Cannot restore the number ${v}`);
    return String(v);
  }
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "string") {
    if (v.includes("\u0000")) throw new Error("Cannot restore a text value containing a NUL character");
    return `'${v.replace(/'/g, "''")}'`;
  }
  throw new Error(`Cannot restore a value of type ${Array.isArray(v) ? "array" : typeof v}`);
}

/**
 * The backup as SQL statements: one INSERT per row, tables in foreign-key order, rows that point at rows of their own table after them.
 * Refuses a backup holding a table the target schema does not have.
 */
export function dumpToStatements(dump: Dump, schema: SchemaRow[]): string[] {
  if (dump.version !== "1") throw new Error(`Unknown backup format ${String(dump.version)}`);
  const known = engineTables(schema);
  for (const t of Object.keys(dump.tables)) if (!known.includes(t)) throw new Error(`Unknown table ${t} in the backup`);
  const lines = ["PRAGMA defer_foreign_keys = on;"];
  for (const t of tableOrder(schema)) {
    const rows = dump.tables[t];
    if (!rows?.length) continue;
    const sql = schema.find((r) => r.type === "table" && r.name === t)!.sql ?? "";
    const self = references(sql).filter((r) => r.table === t);
    for (const row of selfOrdered(rows, self)) {
      const cols = Object.keys(row);
      const stmt = `INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map((c) => literal(row[c])).join(", ")});`;
      if (new TextEncoder().encode(stmt).length > MAX_STATEMENT_BYTES) throw new Error(`A row of ${t} is too large for one statement`);
      lines.push(stmt);
    }
  }
  return lines;
}

/** dumpToStatements as one file for `wrangler d1 execute --file`. */
export function dumpToSql(dump: Dump, schema: SchemaRow[]): string {
  return dumpToStatements(dump, schema).join("\n") + "\n";
}

/** Rough count of rows written by the import: each row once, plus once per index on its table (D1 counts index writes). */
export function estimateWrites(dump: Dump, schema: SchemaRow[]): { rows: number; writes: number } {
  let rows = 0, writes = 0;
  for (const [t, list] of Object.entries(dump.tables)) {
    const indexes = schema.filter((r) => r.type === "index" && r.tbl_name === t).length;
    rows += list.length;
    writes += list.length * (1 + indexes);
  }
  return { rows, writes };
}

/** Text that identifies a row exactly: its columns in name order with their values. */
export function rowKey(row: Record<string, unknown>, columns = Object.keys(row)): string {
  return JSON.stringify([...columns].sort().map((c) => [c, row[c] ?? null]));
}

/** The nightly market rankings: kept in the backup, but only the newest night is restored (see keepNewestRankings). */
export const RANKINGS_TABLE = "market_snapshots";

export interface RankingsTrim { inBackup: number; nights: number; kept: number; keptNight: string | null }

/**
 * The backup with only the newest night of market rankings, to save database writes on the free plan
 * (the Scholar's decision, 17 December 2026). The rankings are 14 nights of 500 rows that the engine fetches again
 * every night; the Top 500 lists live in wave_items and are restored in full. After a restore the ranking check needs
 * only the newest night; the fast track (top 100 for 7 nights) resumes once 7 new nights have built up.
 */
export function keepNewestRankings(dump: Dump): { dump: Dump; rankings: RankingsTrim } {
  const rows = dump.tables[RANKINGS_TABLE];
  if (!rows) return { dump, rankings: { inBackup: 0, nights: 0, kept: 0, keptNight: null } };
  const nights = [...new Set(rows.map((r) => String(r.taken_at)))].sort();
  const keptNight = nights.at(-1) ?? null;
  const kept = rows.filter((r) => String(r.taken_at) === keptNight);
  return {
    dump: { ...dump, tables: { ...dump.tables, [RANKINGS_TABLE]: kept } },
    rankings: { inBackup: rows.length, nights: nights.length, kept: kept.length, keptNight },
  };
}

export interface TableCheck {
  table: string; inBackup: number; restored: number;
  /** Rows in the backup deliberately not restored (older nights of rankings). Not a failure. */
  leftOut: number;
  /** Rows in the backup with no identical restored row, and the reverse. */
  missing: number; extra: number;
  /** Columns the restored table has but the backup's rows lack (a migration newer than the backup). Not a failure. */
  newColumns: string[];
}

export interface RestoreReport {
  ok: boolean;
  /** Tables in the schema that the backup does not contain at all. */
  notInBackup: string[];
  /** Tables in the backup that the schema does not have. */
  notInSchema: string[];
  tables: TableCheck[];
}

/** Compares every row of the restored database with the backup. `restored` holds the rows read back, by table. */
export function compareRestore(dump: Dump, schemaTables: string[], restored: Record<string, Record<string, unknown>[]>,
  leftOut: Record<string, number> = {}): RestoreReport {
  const notInBackup = schemaTables.filter((t) => !(t in dump.tables));
  const notInSchema = Object.keys(dump.tables).filter((t) => !schemaTables.includes(t));
  const tables: TableCheck[] = [];
  for (const t of schemaTables.filter((x) => x in dump.tables)) {
    const want = dump.tables[t];
    const got = restored[t] ?? [];
    const cols = want.length ? Object.keys(want[0]) : got.length ? Object.keys(got[0]) : [];
    const newColumns = got.length ? Object.keys(got[0]).filter((c) => !cols.includes(c)) : [];
    const counts = new Map<string, number>();
    for (const r of want) { const k = rowKey(r, cols); counts.set(k, (counts.get(k) ?? 0) + 1); }
    let extra = 0;
    for (const r of got) {
      const k = rowKey(r, cols);
      const n = counts.get(k) ?? 0;
      if (n > 0) counts.set(k, n - 1); else extra++;
    }
    const missing = [...counts.values()].reduce((a, b) => a + b, 0);
    tables.push({ table: t, inBackup: want.length, restored: got.length, leftOut: leftOut[t] ?? 0, missing, extra, newColumns });
  }
  const ok = !notInBackup.length && !notInSchema.length && tables.every((c) => c.inBackup === c.restored && !c.missing && !c.extra);
  return { ok, notInBackup, notInSchema, tables };
}

/** The report as Markdown, for the workflow's summary page. */
export function formatReport(r: RestoreReport, heading: string): string {
  const out = [`## ${heading}`, "", r.ok ? "**Result: PASSED.** Every table and every row matches the backup." : "**Result: FAILED.** See the differences below.", ""];
  if (r.notInBackup.length) out.push(`Tables missing from the backup: ${r.notInBackup.join(", ")}`, "");
  if (r.notInSchema.length) out.push(`Tables in the backup but not in the database: ${r.notInSchema.join(", ")}`, "");
  out.push("| Table | Rows in backup | Left out by design | Rows restored | Missing | Extra | Match |", "| --- | ---: | ---: | ---: | ---: | ---: | --- |");
  for (const c of r.tables) {
    const match = c.inBackup === c.restored && !c.missing && !c.extra;
    out.push(`| ${c.table} | ${c.inBackup + c.leftOut} | ${c.leftOut} | ${c.restored} | ${c.missing} | ${c.extra} | ${match ? "yes" : "**NO**"} |`);
  }
  const added = r.tables.filter((c) => c.newColumns.length);
  if (added.length) out.push("", "Columns added by migrations newer than the backup (filled with their defaults, not a failure): " +
    added.map((c) => `${c.table} (${c.newColumns.join(", ")})`).join("; "));
  const total = r.tables.reduce((a, c) => a + c.inBackup + c.leftOut, 0);
  const left = r.tables.reduce((a, c) => a + c.leftOut, 0);
  out.push("", `${r.tables.length} tables, ${total} rows in the backup` + (left ? `, of which ${left} left out by design (older nights of market rankings).` : "."));
  return out.join("\n") + "\n";
}
