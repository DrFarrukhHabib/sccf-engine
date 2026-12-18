-- Corrections to a token's identifying details (name, ticker, CoinGecko id, CoinMarketCap id), made by the Scholar on
-- the desk with a note (18 December 2026, after the TEL contract migration left an old CoinGecko id). The token's
-- current values stay in assets; every change is kept here, append-only.
CREATE TABLE asset_detail_changes (
  id INTEGER PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  field TEXT NOT NULL CHECK (field IN ('name', 'ticker', 'coingecko_id', 'cmc_id')),
  old_value TEXT,
  new_value TEXT,
  note TEXT NOT NULL,
  by_whom TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX asset_detail_changes_asset ON asset_detail_changes (asset_id, at);
CREATE INDEX asset_detail_changes_at ON asset_detail_changes (at);
CREATE TRIGGER asset_detail_changes_no_update BEFORE UPDATE ON asset_detail_changes BEGIN SELECT RAISE(ABORT, 'detail changes are append-only'); END;
CREATE TRIGGER asset_detail_changes_no_delete BEFORE DELETE ON asset_detail_changes BEGIN SELECT RAISE(ABORT, 'detail changes are append-only'); END;
