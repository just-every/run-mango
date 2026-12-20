-- Only a date-aware confirmation writer can opt a contact into dated reports.
-- Never backfill: the old cursor cannot distinguish unsent work from a lost acknowledgement.
CREATE TABLE signup_report_days (
  contact_id TEXT PRIMARY KEY NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  source_day TEXT NOT NULL CHECK (date(source_day, '+0 days') IS source_day)
);
