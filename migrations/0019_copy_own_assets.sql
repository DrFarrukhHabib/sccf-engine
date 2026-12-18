-- A copy the Scholar sent for its own ruling gets its own SCCF id later, when the AI Analyst registers and reviews it.
-- The id is recorded here automatically (18 December 2026), so the original's `copies` list names it without anyone
-- deciding the copy again. Append-only; the first link of a copy stands unless the Scholar gives another id.
CREATE TABLE copy_own_assets (
  id INTEGER PRIMARY KEY,
  copy_id TEXT NOT NULL UNIQUE REFERENCES copies(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  at TEXT NOT NULL
);
CREATE INDEX copy_own_assets_at ON copy_own_assets (at);
CREATE TRIGGER copy_own_assets_no_update BEFORE UPDATE ON copy_own_assets BEGIN SELECT RAISE(ABORT, 'copy links are append-only'); END;
CREATE TRIGGER copy_own_assets_no_delete BEFORE DELETE ON copy_own_assets BEGIN SELECT RAISE(ABORT, 'copy links are append-only'); END;
