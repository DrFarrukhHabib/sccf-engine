-- One row per run of a scheduled job (code review item 11): when it started and finished, whether every step
-- succeeded, and the job's own report as JSON. The daily job keeps the newest 90 rows.
CREATE TABLE IF NOT EXISTS job_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  ok INTEGER,
  report TEXT
);
CREATE INDEX IF NOT EXISTS job_runs_job_started ON job_runs (job, started_at);
