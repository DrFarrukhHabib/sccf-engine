-- Bridged and wrapped copies of an asset (token identity, design of 17 December 2026, PR 2 of 4).
-- Whether a copy counts as its original asset is a Shariah judgment on who holds the backing, so the AI Analyst
-- prepares a check and the Scholar decides. Every table here is append-only: a change is a new row.

CREATE TABLE copies (
  id TEXT PRIMARY KEY,                       -- e.g. SCCF-0104-C01
  original_asset_id TEXT NOT NULL REFERENCES assets(id),
  name TEXT NOT NULL,
  ticker TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bridged', 'wrapped', 'wrapped_native')),
  created_at TEXT NOT NULL
);
CREATE INDEX copies_original ON copies (original_asset_id);

-- One row per check the AI Analyst submits. A newer check of the same copy replaces nothing until it is decided.
CREATE TABLE copy_checks (
  id TEXT PRIMARY KEY,
  copy_id TEXT NOT NULL REFERENCES copies(id),
  backing_held_by TEXT NOT NULL CHECK (backing_held_by IN ('bridge contract', 'issuer', 'custodian')),
  backing_name TEXT NOT NULL,
  backing_verifiable TEXT NOT NULL CHECK (backing_verifiable IN ('yes', 'no', 'not_found')),
  added_feature TEXT NOT NULL CHECK (added_feature IN ('yes', 'no', 'not_found')),
  chain_ids TEXT NOT NULL,                   -- JSON array of swap-chain ids
  addresses TEXT NOT NULL,                   -- JSON [{chainId, address}]: found in research, unchecked
  summary TEXT NOT NULL,                     -- for the Scholar only
  evidence TEXT NOT NULL,                    -- JSON [{text, sourceUrl, accessedAt}]
  created_at TEXT NOT NULL
);
CREATE INDEX copy_checks_copy ON copy_checks (copy_id, created_at);

-- The Scholar's decision on one check: the copy inherits the original's ruling, needs its own ruling, or is returned.
CREATE TABLE copy_decisions (
  id INTEGER PRIMARY KEY,
  check_id TEXT NOT NULL UNIQUE REFERENCES copy_checks(id),
  copy_id TEXT NOT NULL REFERENCES copies(id),
  decision TEXT NOT NULL CHECK (decision IN ('inherits', 'own_ruling', 'returned')),
  own_asset_id TEXT REFERENCES assets(id),
  note TEXT,
  by_whom TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX copy_decisions_copy ON copy_decisions (copy_id, id);
CREATE INDEX copy_decisions_at ON copy_decisions (at);

-- The AI Analyst's record that it looked for an asset's copies on the six swap chains (found may be 0).
CREATE TABLE copy_surveys (
  id INTEGER PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  found INTEGER NOT NULL,
  note TEXT,
  at TEXT NOT NULL
);
CREATE INDEX copy_surveys_asset ON copy_surveys (asset_id);

CREATE TRIGGER copies_no_update BEFORE UPDATE ON copies BEGIN SELECT RAISE(ABORT, 'copies are append-only'); END;
CREATE TRIGGER copies_no_delete BEFORE DELETE ON copies BEGIN SELECT RAISE(ABORT, 'copies are append-only'); END;
CREATE TRIGGER copy_checks_no_update BEFORE UPDATE ON copy_checks BEGIN SELECT RAISE(ABORT, 'copy checks are append-only'); END;
CREATE TRIGGER copy_checks_no_delete BEFORE DELETE ON copy_checks BEGIN SELECT RAISE(ABORT, 'copy checks are append-only'); END;
CREATE TRIGGER copy_decisions_no_update BEFORE UPDATE ON copy_decisions BEGIN SELECT RAISE(ABORT, 'copy decisions are append-only'); END;
CREATE TRIGGER copy_decisions_no_delete BEFORE DELETE ON copy_decisions BEGIN SELECT RAISE(ABORT, 'copy decisions are append-only'); END;
CREATE TRIGGER copy_surveys_no_update BEFORE UPDATE ON copy_surveys BEGIN SELECT RAISE(ABORT, 'copy surveys are append-only'); END;
CREATE TRIGGER copy_surveys_no_delete BEFORE DELETE ON copy_surveys BEGIN SELECT RAISE(ABORT, 'copy surveys are append-only'); END;
