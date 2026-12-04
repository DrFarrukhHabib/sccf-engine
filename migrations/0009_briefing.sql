-- The AI Analyst's plain-language briefing for the Scholar (JSON: project, token, findings, uncertain, reasoning).
-- Internal only: never part of the public record.
ALTER TABLE rulings ADD COLUMN briefing TEXT;
