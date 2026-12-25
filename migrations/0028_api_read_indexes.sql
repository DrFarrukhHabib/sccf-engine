-- Indexes so one client request looks its rows up instead of scanning whole tables (code review of 25 December 2026:
-- a single-token request read about 4,000 rows, and the free plan's 5 million a day are shared by every client).
CREATE INDEX IF NOT EXISTS signatures_at ON signatures (at);
CREATE INDEX IF NOT EXISTS events_type_at ON events (type, at);
CREATE INDEX IF NOT EXISTS network_addresses_address ON network_addresses (LOWER(address));
CREATE INDEX IF NOT EXISTS assets_coingecko_lower ON assets (LOWER(coingecko_id));
