import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { exportAll, type Dump } from "../src/jobs/daily";
import {
  compareRestore, dumpToSql, dumpToStatements, engineTables, estimateWrites, formatReport, literal, references, tableOrder, type SchemaRow,
} from "../src/restore/plan";

const db = env.DB;
const target = env.RESTORE_DB;

async function schemaOf(d: D1Database): Promise<SchemaRow[]> {
  return (await d.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master").all<SchemaRow>()).results;
}

async function readAll(d: D1Database, tables: string[]) {
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const t of tables) out[t] = (await d.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all<Record<string, unknown>>()).results;
  return out;
}

async function apply(d: D1Database, statements: string[]) {
  await d.batch(statements.map((s) => d.prepare(s)));
}

beforeAll(async () => {
  await db.batch([
    db.prepare("INSERT INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')"),
    db.prepare("INSERT INTO assets (id, cmc_id, name, ticker, class) VALUES ('SCCF-0001', '1', 'Bitcoin', 'BTC', 'NATIVE')"),
    db.prepare("INSERT INTO assets (id, cmc_id, name, ticker, class) VALUES ('SCCF-0002', '2', 'O''Coin; with \"quotes\"\nand a new line', 'OC', 'NATIVE')"),
    db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, created_at) VALUES ('R-1', 'SCCF-0001', '1.0', 'Halal', 'H1', 'High', '2026-11-15')"),
    db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, confidence, supersedes, created_at) VALUES ('R-2', 'SCCF-0001', '1.0', 'Halal', 'H1', 'High', 'R-1', '2026-11-20')"),
    db.prepare("INSERT INTO public_fields (ruling_id, what, usage_line, card_json) VALUES ('R-1', 'The coin.', 'Use it.', '{\"statusLabel\":\"Halal\"}')"),
    db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES ('R-1', 'approved', 'Scholar', '2026-11-15T00:00:00Z')"),
    db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES ('SCCF-0001', 'R-1', 'Approval', '2026-11-15', 'ok')"),
    db.prepare("INSERT INTO job_runs (job, started_at) VALUES ('daily', '2026-12-11T03:17:00Z')"),
  ]);
});

describe("restore test: backup to SQL", () => {
  it("reads column-level and table-level foreign keys", () => {
    expect(references(`CREATE TABLE x (id TEXT PRIMARY KEY, a TEXT NOT NULL REFERENCES assets(id), "b" TEXT, FOREIGN KEY (b) REFERENCES rulings(id), note TEXT DEFAULT 'a, b')`))
      .toEqual([{ column: "a", table: "assets", target: "id" }, { column: "b", table: "rulings", target: "id" }]);
    expect(references("CREATE TABLE y (\n  id TEXT, -- a comment, with commas, here\n  asset_id TEXT REFERENCES assets(id) /* x, y */\n)"))
      .toEqual([{ column: "asset_id", table: "assets", target: "id" }]);
  });

  it("finds every foreign key in the real schema", async () => {
    const rulings = (await schemaOf(target)).find((r) => r.name === "rulings")!.sql!;
    expect(references(rulings)).toEqual(expect.arrayContaining([
      { column: "asset_id", table: "assets", target: "id" },
      { column: "criteria_version", table: "criteria_versions", target: "version" },
      { column: "supersedes", table: "rulings", target: "id" },
    ]));
    const all = (await schemaOf(target)).filter((r) => r.type === "table" && r.sql).flatMap((r) => references(r.sql!));
    expect(all.length).toBe(16); // every REFERENCES in migrations/*.sql
  });

  it("orders tables after the tables they point at", async () => {
    const order = tableOrder(await schemaOf(target));
    expect(order.length).toBe(engineTables(await schemaOf(target)).length);
    for (const [child, parent] of [["rulings", "assets"], ["rulings", "criteria_versions"], ["signatures", "rulings"], ["events", "rulings"], ["wave_items", "waves"]])
      expect(order.indexOf(child), `${child} after ${parent}`).toBeGreaterThan(order.indexOf(parent));
  });

  it("writes literals safely", () => {
    expect(literal(null)).toBe("NULL");
    expect(literal(42)).toBe("42");
    expect(literal(1.5)).toBe("1.5");
    expect(literal("it's")).toBe("'it''s'");
    expect(() => literal([1])).toThrow(/array/);
    expect(() => literal("a\u0000b")).toThrow(/NUL/);
  });

  it("refuses a backup with a table the database does not have", async () => {
    const dump: Dump = { version: "1", exportedAt: "x", tables: { not_a_table: [] } };
    expect(() => dumpToSql(dump, [])).toThrow(/Unknown table not_a_table/);
  });

  it("puts a ruling after the ruling it supersedes, whatever the order in the backup", async () => {
    const dump = await exportAll(db);
    dump.tables.rulings.reverse();
    const sql = dumpToSql(dump, await schemaOf(target));
    expect(sql.startsWith("PRAGMA defer_foreign_keys = on;\n")).toBe(true);
    expect(sql.indexOf("'R-1'")).toBeLessThan(sql.indexOf("'R-2', 'SCCF-0001'"));
  });

  it("round-trips into an empty migrated database, and the comparison passes", async () => {
    const dump = JSON.parse(JSON.stringify(await exportAll(db))) as Dump;
    const schema = await schemaOf(target);
    await apply(target, dumpToStatements(dump, schema));
    const tables = engineTables(schema);
    const report = compareRestore(dump, tables, await readAll(target, tables));
    expect(report.notInBackup).toEqual([]);
    expect(report.notInSchema).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.tables.find((t) => t.table === "assets")).toMatchObject({ inBackup: 2, restored: 2, missing: 0, extra: 0 });
    const name = await target.prepare("SELECT name FROM assets WHERE id = 'SCCF-0002'").first<{ name: string }>();
    expect(name?.name).toBe("O'Coin; with \"quotes\"\nand a new line");
    expect(formatReport(report, "Restore test")).toContain("**Result: PASSED.**");

    // A changed row, a lost row, and a table missing from the backup each fail the check.
    const restored = await readAll(target, tables);
    restored.assets[0] = { ...restored.assets[0], name: "Changed" };
    restored.events = [];
    const bad = compareRestore(dump, [...tables, "brand_new_table"], restored);
    expect(bad.ok).toBe(false);
    expect(bad.notInBackup).toEqual(["brand_new_table"]);
    expect(bad.tables.find((t) => t.table === "assets")).toMatchObject({ missing: 1, extra: 1 });
    expect(bad.tables.find((t) => t.table === "events")).toMatchObject({ inBackup: 1, restored: 0, missing: 1 });
    expect(formatReport(bad, "Restore test")).toContain("**Result: FAILED.**");
  });

  it("does not count columns added by a newer migration as a difference", () => {
    const dump: Dump = { version: "1", exportedAt: "x", tables: { t: [{ id: 1 }] } };
    const report = compareRestore(dump, ["t"], { t: [{ id: 1, added: null }] });
    expect(report.ok).toBe(true);
    expect(report.tables[0].newColumns).toEqual(["added"]);
  });

  it("estimates writes as rows plus one per index", async () => {
    const dump: Dump = { version: "1", exportedAt: "x", tables: { a: [{}, {}], b: [{}] } };
    const schema: SchemaRow[] = [
      { type: "table", name: "a", tbl_name: "a", sql: "" }, { type: "index", name: "a_1", tbl_name: "a", sql: null },
      { type: "table", name: "b", tbl_name: "b", sql: "" },
    ];
    expect(estimateWrites(dump, schema)).toEqual({ rows: 3, writes: 5 });
  });
});
