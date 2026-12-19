-- Data check (launch checklist stage 5): the Scholar's "this is fine" on one point, and his spot-checks of older rulings.
-- The key names the check and the rulings concerned, so a new ruling of the token is checked afresh. Append-only.
CREATE TABLE quality_decisions (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('accepted', 'spot_ok')),
  note TEXT,
  by_whom TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TRIGGER quality_decisions_no_update BEFORE UPDATE ON quality_decisions BEGIN SELECT RAISE(ABORT, 'quality decisions are append-only'); END;
CREATE TRIGGER quality_decisions_no_delete BEFORE DELETE ON quality_decisions BEGIN SELECT RAISE(ABORT, 'quality decisions are append-only'); END;
