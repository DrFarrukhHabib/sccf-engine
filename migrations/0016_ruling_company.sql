-- Tokenized shares ruled "Check the company" (S1): the company behind the token, so a user can look it up on a Shariah
-- stock-screening service (token identity, design of 17 December 2026, PR 4 of 4). Stored with the ruling; append-only.
CREATE TABLE ruling_company (
  ruling_id TEXT PRIMARY KEY REFERENCES rulings(id),
  name TEXT NOT NULL,
  stock_ticker TEXT NOT NULL,
  exchange TEXT NOT NULL
);
CREATE TRIGGER ruling_company_no_update BEFORE UPDATE ON ruling_company BEGIN SELECT RAISE(ABORT, 'ruling company details are append-only'); END;
CREATE TRIGGER ruling_company_no_delete BEFORE DELETE ON ruling_company BEGIN SELECT RAISE(ABORT, 'ruling company details are append-only'); END;
