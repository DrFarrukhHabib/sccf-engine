-- Gold and silver tokens: which metal is behind the token (Scholar's decision, 18 December 2026). The same metal is
-- exchanged only in equal weight, so an app that swaps tokens must refuse to swap one gold token directly for another.
-- Stored with the ruling; append-only.
CREATE TABLE ruling_metal (
  ruling_id TEXT PRIMARY KEY REFERENCES rulings(id),
  metal TEXT NOT NULL CHECK (metal IN ('gold', 'silver'))
);
CREATE TRIGGER ruling_metal_no_update BEFORE UPDATE ON ruling_metal BEGIN SELECT RAISE(ABORT, 'ruling metal is append-only'); END;
CREATE TRIGGER ruling_metal_no_delete BEFORE DELETE ON ruling_metal BEGIN SELECT RAISE(ABORT, 'ruling metal is append-only'); END;
