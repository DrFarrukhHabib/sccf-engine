-- A wrapped or bridged copy with its own ruling (for example WBTC) follows its original's current ruling
-- (token identity, design of 17 December 2026, PR 3 of 4). Append-only, like rulings.

-- The original a WRAP draft took its ruling from, stored with the draft (before, it was used only while checking it).
CREATE TABLE ruling_underlying (
  ruling_id TEXT PRIMARY KEY REFERENCES rulings(id),
  underlying_asset_id TEXT NOT NULL REFERENCES assets(id),
  has_feature INTEGER NOT NULL               -- 1 when the copy adds a feature (WRAP-4): it then takes the stricter ruling
);

-- For WRAP rulings drafted before this table existed: the AI Analyst proposes the original, the Scholar confirms.
CREATE TABLE wrap_link_proposals (
  id TEXT PRIMARY KEY,
  copy_asset_id TEXT NOT NULL REFERENCES assets(id),
  original_asset_id TEXT NOT NULL REFERENCES assets(id),
  has_feature INTEGER NOT NULL,
  note TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX wrap_link_proposals_copy ON wrap_link_proposals (copy_asset_id, at);

CREATE TABLE wrap_link_decisions (
  id INTEGER PRIMARY KEY,
  proposal_id TEXT NOT NULL UNIQUE REFERENCES wrap_link_proposals(id),
  decision TEXT NOT NULL CHECK (decision IN ('confirmed', 'rejected')),
  note TEXT,
  by_whom TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TRIGGER ruling_underlying_no_update BEFORE UPDATE ON ruling_underlying BEGIN SELECT RAISE(ABORT, 'ruling links are append-only'); END;
CREATE TRIGGER ruling_underlying_no_delete BEFORE DELETE ON ruling_underlying BEGIN SELECT RAISE(ABORT, 'ruling links are append-only'); END;
CREATE TRIGGER wrap_link_proposals_no_update BEFORE UPDATE ON wrap_link_proposals BEGIN SELECT RAISE(ABORT, 'link proposals are append-only'); END;
CREATE TRIGGER wrap_link_proposals_no_delete BEFORE DELETE ON wrap_link_proposals BEGIN SELECT RAISE(ABORT, 'link proposals are append-only'); END;
CREATE TRIGGER wrap_link_decisions_no_update BEFORE UPDATE ON wrap_link_decisions BEGIN SELECT RAISE(ABORT, 'link decisions are append-only'); END;
CREATE TRIGGER wrap_link_decisions_no_delete BEFORE DELETE ON wrap_link_decisions BEGIN SELECT RAISE(ABORT, 'link decisions are append-only'); END;
