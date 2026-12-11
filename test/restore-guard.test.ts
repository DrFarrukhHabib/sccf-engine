import { describe, expect, it } from "vitest";
import wranglerToml from "../wrangler.toml?raw";
import { assertSafeTarget, backupDays, liveDatabase, newestBackup, RESTORE_DB_NAME } from "../src/restore/guard";

const live = liveDatabase(wranglerToml);

describe("restore test guard", () => {
  it("reads the live database from wrangler.toml", () => {
    expect(live).toEqual({ name: "sccf", id: "35755f80-bcef-41d3-b026-c3b83a8e1ee5" });
    expect(() => liveDatabase("name = 'x'")).toThrow(/Could not read/);
  });

  it("refuses the live database by name", () => {
    expect(() => assertSafeTarget({ name: "sccf", id: "aaaaaaaa-0000-4000-8000-000000000000" }, live)).toThrow(/only "sccf-restore-test"/);
  });

  it("refuses the live database's ID even under the spare name", () => {
    expect(() => assertSafeTarget({ name: RESTORE_DB_NAME, id: live.id.toUpperCase() }, live)).toThrow(/live database's ID/);
    expect(() => assertSafeTarget({ name: RESTORE_DB_NAME, id: "" }, live)).toThrow(/live database's ID/);
  });

  it("refuses any other database", () => {
    expect(() => assertSafeTarget({ name: "something-else", id: "bbbbbbbb-0000-4000-8000-000000000000" }, live)).toThrow(/Refusing/);
  });

  it("allows only the spare database with its own ID", () => {
    expect(() => assertSafeTarget({ name: RESTORE_DB_NAME, id: "cccccccc-0000-4000-8000-000000000000" }, live)).not.toThrow();
  });

  it("looks in the given day, or today and yesterday", () => {
    expect(backupDays("2026-12-11")).toEqual(["2026-12-11"]);
    expect(backupDays(undefined, new Date("2026-01-01T00:30:00Z"))).toEqual(["2026-01-01", "2025-12-31"]);
    expect(() => backupDays("11/12/2026")).toThrow(/2026-12-11/);
  });

  it("picks the newest backup file", () => {
    expect(newestBackup([
      "exports/2026-12-10/2026-12-10T03:17:40.123Z.json",
      "exports/2026-12-11/2026-12-11T03:17:41.000Z.json",
      "exports/2026-12-11/notes.txt",
    ])).toBe("exports/2026-12-11/2026-12-11T03:17:41.000Z.json");
    expect(newestBackup([])).toBeUndefined();
  });
});
