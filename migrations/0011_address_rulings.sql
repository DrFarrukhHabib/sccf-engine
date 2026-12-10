-- Contract addresses belong to the draft that submitted them (code review of 10 Dec 2026, item 2).
-- Clients see only the published ruling's addresses, so a returned or waiting draft's addresses never reach them.
ALTER TABLE network_addresses ADD COLUMN ruling_id TEXT REFERENCES rulings(id);
-- A draft wrote its addresses with checked_at equal to its own created_at, so each existing row can be linked to its draft.
UPDATE network_addresses SET ruling_id = (
  SELECT r.id FROM rulings r WHERE r.asset_id = network_addresses.asset_id AND r.created_at = network_addresses.checked_at ORDER BY r.rowid LIMIT 1)
WHERE source = 'analyst' AND ruling_id IS NULL;
-- Each draft keeps its own list: the same address may now appear under several rulings of one token.
DROP INDEX IF EXISTS network_addresses_unique;
CREATE UNIQUE INDEX network_addresses_unique ON network_addresses (asset_id, COALESCE(ruling_id, ''), network, address);
CREATE INDEX IF NOT EXISTS network_addresses_ruling ON network_addresses (ruling_id);
