-- Finished answers (agreed with the Scholar on 20 December 2026): a question carries a complete ruling, public text
-- included, for each answer he can choose, so choosing one publishes exactly what he read. Questions and copy checks
-- are tested by the Checker before he sees them. Every table here is append-only.

CREATE TABLE question_drafts (
  question_id TEXT PRIMARY KEY REFERENCES questions(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  body TEXT NOT NULL,      -- JSON: the part of the draft that every answer shares
  options TEXT NOT NULL,   -- JSON [{label, change, status, code, decidingCheck, what, why, how, know, usageLine}]
  at TEXT NOT NULL
);
CREATE INDEX question_drafts_asset ON question_drafts (asset_id);

CREATE TABLE question_checks (
  question_id TEXT PRIMARY KEY REFERENCES questions(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  question TEXT NOT NULL,  -- as it was asked: a returned question is closed and reworded as the Checker's note
  verdict TEXT NOT NULL CHECK (verdict IN ('passed', 'returned', 'attention')),
  summary TEXT NOT NULL,
  problems TEXT NOT NULL,
  opened TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX question_checks_asset ON question_checks (asset_id, at);

CREATE TABLE copy_reviews (
  check_id TEXT PRIMARY KEY REFERENCES copy_checks(id),
  copy_id TEXT NOT NULL REFERENCES copies(id),
  verdict TEXT NOT NULL CHECK (verdict IN ('passed', 'returned', 'attention')),
  summary TEXT NOT NULL,
  problems TEXT NOT NULL,
  opened TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX copy_reviews_copy ON copy_reviews (copy_id, at);

CREATE TRIGGER question_drafts_no_update BEFORE UPDATE ON question_drafts BEGIN SELECT RAISE(ABORT, 'question drafts are append-only'); END;
CREATE TRIGGER question_drafts_no_delete BEFORE DELETE ON question_drafts BEGIN SELECT RAISE(ABORT, 'question drafts are append-only'); END;
CREATE TRIGGER question_checks_no_update BEFORE UPDATE ON question_checks BEGIN SELECT RAISE(ABORT, 'question checks are append-only'); END;
CREATE TRIGGER question_checks_no_delete BEFORE DELETE ON question_checks BEGIN SELECT RAISE(ABORT, 'question checks are append-only'); END;
CREATE TRIGGER copy_reviews_no_update BEFORE UPDATE ON copy_reviews BEGIN SELECT RAISE(ABORT, 'copy reviews are append-only'); END;
CREATE TRIGGER copy_reviews_no_delete BEFORE DELETE ON copy_reviews BEGIN SELECT RAISE(ABORT, 'copy reviews are append-only'); END;
