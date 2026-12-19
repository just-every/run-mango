-- With MAIL_PROVIDER=rer Mango reports each confirmed opt-in to its Business as a company number. One row: the last
-- consent record reported, so the minute Cron reads only newer confirmations. Reporting starts when this migration runs.
CREATE TABLE signup_report_cursor (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  confirmed_at INTEGER NOT NULL,
  consent_evidence_id TEXT NOT NULL
);
INSERT INTO signup_report_cursor (id, confirmed_at, consent_evidence_id)
VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), '');
