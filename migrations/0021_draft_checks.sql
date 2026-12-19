-- The Checker: an independent second look at each waiting draft (agreed with the Scholar on 19 December 2026).
-- passed: its sources support it. returned: sent back to the AI Analyst. attention: left for the Scholar, with the problems.
-- It never approves or changes a ruling. One check per draft; append-only.
CREATE TABLE draft_checks (
  ruling_id TEXT PRIMARY KEY REFERENCES rulings(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  verdict TEXT NOT NULL CHECK (verdict IN ('passed', 'returned', 'attention')),
  summary TEXT NOT NULL,          -- for the Scholar, one to three sentences
  problems TEXT NOT NULL,         -- JSON [{where, problem, sourceUrl?}]
  opened TEXT NOT NULL,           -- JSON [url]: the draft's sources the Checker opened
  at TEXT NOT NULL
);
CREATE INDEX draft_checks_asset ON draft_checks (asset_id, at);
CREATE TRIGGER draft_checks_no_update BEFORE UPDATE ON draft_checks BEGIN SELECT RAISE(ABORT, 'draft checks are append-only'); END;
CREATE TRIGGER draft_checks_no_delete BEFORE DELETE ON draft_checks BEGIN SELECT RAISE(ABORT, 'draft checks are append-only'); END;
