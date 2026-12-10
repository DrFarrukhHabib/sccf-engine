-- Each ruling keeps the exact wording of the questions it was decided under (Scholar's decision of 10 Dec 2026,
-- code review item 10). Rule wording is edited in place, so the catalog alone shows only today's wording.
-- Rows written before this change stay empty: their wording at the time was not recorded.
ALTER TABLE ruling_checks ADD COLUMN question TEXT;
ALTER TABLE rulings ADD COLUMN deciding_question TEXT;
