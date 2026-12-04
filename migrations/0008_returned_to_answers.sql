-- Drafts the Scholar returned before 4 Dec 2026 never reached the AI Analyst. Give each still-unanswered
-- return (a draft that is not approved and has no newer draft) its note as an answered question, as returns do now.
INSERT INTO questions (id, asset_id, ruling_id, question, answer, answered_at, applied)
SELECT lower(hex(randomblob(16))), r.asset_id, r.id, 'Returned by the Scholar: redraft this token following the answer.', e.detail, e.at, 0
FROM events e JOIN rulings r ON r.id = e.ruling_id
WHERE e.type = 'Return'
  AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = r.id AND s.role IN ('approved', 'standing'))
  AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = r.id)
  AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.asset_id = r.asset_id AND n.created_at > r.created_at)
  AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.ruling_id = r.id AND q.answer = e.detail);
