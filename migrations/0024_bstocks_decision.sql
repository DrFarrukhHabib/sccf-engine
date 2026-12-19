-- The Scholar's decision of 19 December 2026 on the bStocks programme: borrowed backing alone does not make ownership
-- unconfirmed. Reopens the four published bStocks rulings that rested on it, or on documents not read, exactly as the
-- desk's "Redraft, keep it public meanwhile" does. The new drafts go to him; nothing is approved or withdrawn here.
INSERT INTO questions (id, asset_id, ruling_id, question, answer, answered_at, applied)
SELECT lower(hex(randomblob(16))), a.id,
  (SELECT r.id FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
   WHERE r.asset_id = a.id AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return') ORDER BY s.at DESC LIMIT 1),
  'Reopened by the Scholar: redraft this token following the answer.',
  'Decision of 19 December 2026 for all bStocks: that the programme borrows its backing shares does not by itself make ownership unconfirmed. Rule this token as CRCLB and MSTRB were ruled. Read the bStocks prospectus: if it confirms that the shares are held for the holders, kept separate and delivered or sold on exit, answer no to STOCK-3. Any other problem (a derivative or leveraged product, a debt note, a plainly prohibited business, proven fraud) still counts as usual. This replaces the earlier answer given on QQQB.',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 0
FROM assets a WHERE a.class = 'STOCK' AND a.name LIKE '%bStocks%' AND a.ticker IN ('QQQB', 'GOOGLB', 'NVDAB', 'SPCXB')
  AND EXISTS (SELECT 1 FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
   WHERE r.asset_id = a.id AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return'));
