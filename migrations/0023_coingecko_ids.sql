-- CoinGecko ids missing from 32 Halal tokens, found by the data check of 19 December 2026. Each was matched by the token's
-- contract address in CoinGecko's own list, not by name; P2P Foundation (no address with its ruling) by its project, p2p.me.
-- Humanity (H) is left out: CoinGecko lists a new contract, so the token needs a re-review first.
-- Fills empty ids only, never an id that another token already has. Recorded like a correction on the desk.
CREATE TABLE tmp_ids (asset_id TEXT PRIMARY KEY, ticker TEXT NOT NULL, cg TEXT NOT NULL);
INSERT INTO tmp_ids (asset_id, ticker, cg) VALUES
  ('SCCF-0002', 'AIXBT', 'aixbt'),
  ('SCCF-0007', 'FET', 'fetch-ai'),
  ('SCCF-0020', 'LINK', 'chainlink'),
  ('SCCF-0021', 'CHZ', 'chiliz'),
  ('SCCF-0028', '2Z', 'doublezero'),
  ('SCCF-0039', 'GEOD', 'geodnet'),
  ('SCCF-0041', 'GRASS', 'grass'),
  ('SCCF-0043', 'HNT', 'helium'),
  ('SCCF-0044', 'HONEY', 'hivemapper'),
  ('SCCF-0046', 'IMX', 'immutable-x'),
  ('SCCF-0052', 'KAITO', 'kaito'),
  ('SCCF-0056', 'ZRO', 'layerzero'),
  ('SCCF-0057', 'LDO', 'lido-dao'),
  ('SCCF-0059', 'MNT', 'mantle'),
  ('SCCF-0061', 'MNDE', 'marinade'),
  ('SCCF-0065', 'MOCA', 'mocaverse'),
  ('SCCF-0069', 'OP', 'optimism'),
  ('SCCF-0070', 'P2P', 'p2p-protocol'),
  ('SCCF-0080', 'QNT', 'quant-network'),
  ('SCCF-0081', 'RED', 'redstone-oracles'),
  ('SCCF-0086', 'P2P', 'sentinel'),
  ('SCCF-0107', 'VVV', 'venice-token'),
  ('SCCF-0108', 'VIRTUAL', 'virtual-protocol'),
  ('SCCF-0109', 'WAL', 'walrus-2'),
  ('SCCF-0112', 'WLD', 'worldcoin-wld'),
  ('SCCF-0118', 'NUIT', 'nuit'),
  ('SCCF-0119', 'PENGU', 'pudgy-penguins'),
  ('SCCF-0137', 'FAI', 'freysa-ai'),
  ('SCCF-0257', 'GROW', 'grow'),
  ('SCCF-0281', 'DGAI', 'dgrid-ai'),
  ('SCCF-0289', 'Q', 'quack-ai'),
  ('SCCF-0303', 'RALLY', 'rally-3');
DELETE FROM tmp_ids WHERE NOT EXISTS (SELECT 1 FROM assets a WHERE a.id = tmp_ids.asset_id AND a.ticker = tmp_ids.ticker AND a.coingecko_id IS NULL)
  OR EXISTS (SELECT 1 FROM assets o WHERE o.coingecko_id = tmp_ids.cg);
INSERT INTO asset_detail_changes (asset_id, field, old_value, new_value, note, by_whom, at)
  SELECT asset_id, 'coingecko_id', NULL, cg, 'Missing id, matched in CoinGecko''s list; approved by the Scholar with the pull request', 'Data check', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM tmp_ids;
UPDATE assets SET coingecko_id = (SELECT cg FROM tmp_ids t WHERE t.asset_id = assets.id) WHERE id IN (SELECT asset_id FROM tmp_ids);
DROP TABLE tmp_ids;
