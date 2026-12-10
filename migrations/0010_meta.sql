-- Small key/value facts about the engine itself, e.g. when the AI Analyst last checked in (analyst_seen).
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
