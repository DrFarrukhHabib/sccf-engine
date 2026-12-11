// The restore test may only ever create, fill and delete this one spare database.
// Every step that changes a database checks the target here first.

/** The only database the restore test may touch. */
export const RESTORE_DB_NAME = "sccf-restore-test";

export interface DatabaseRef { name: string; id: string }

/** The live database named in wrangler.toml. */
export function liveDatabase(toml: string): DatabaseRef {
  const name = /^\s*database_name\s*=\s*"([^"]+)"/m.exec(toml)?.[1];
  const id = /^\s*database_id\s*=\s*"([^"]+)"/m.exec(toml)?.[1];
  if (!name || !id) throw new Error("Could not read the live database from wrangler.toml; stopping.");
  return { name, id };
}

/** Throws unless `target` is the spare database and is not the live database by name or by ID. */
export function assertSafeTarget(target: DatabaseRef, live: DatabaseRef): void {
  if (target.name !== RESTORE_DB_NAME) throw new Error(`Refusing to touch database "${target.name}": only "${RESTORE_DB_NAME}" is allowed.`);
  if (target.name === live.name) throw new Error(`Refusing to touch the live database "${live.name}".`);
  if (!target.id || target.id.toLowerCase() === live.id.toLowerCase()) throw new Error("Refusing: the target database ID is the live database's ID.");
}

/** Backup folders (exports/YYYY-MM-DD/) to look in: the given day, or today and yesterday (UTC). */
export function backupDays(given: string | undefined, now = new Date()): string[] {
  if (given) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(given)) throw new Error(`The backup date must look like 2026-12-11, not "${given}".`);
    return [given];
  }
  const day = (offset: number) => new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
  return [day(0), day(1)];
}

/** The newest backup key among `keys` (they are named by export time, so the last in name order is the newest). */
export function newestBackup(keys: string[]): string | undefined {
  return keys.filter((k) => /^exports\/\d{4}-\d{2}-\d{2}\/.+\.json$/.test(k)).sort().at(-1);
}
