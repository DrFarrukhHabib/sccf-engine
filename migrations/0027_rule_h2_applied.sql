-- The Scholar approved rule proposal r-2026-12-21-h2-use-conditions on 21 December 2026. The new line <TABLE>-AVOID
-- (Halal, H2) is now in eight tables (catalog import on deploy). It applies to new reviews and normal re-reviews only.
UPDATE rule_proposals SET applied = 1 WHERE id = 'r-2026-12-21-h2-use-conditions' AND decision = 'approved';
