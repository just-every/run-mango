CREATE TABLE newsletter_sponsorships (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL UNIQUE REFERENCES campaigns(id),
  revision_id TEXT NOT NULL REFERENCES campaign_revisions(id),
  sponsor_name TEXT NOT NULL,
  booked_by TEXT NOT NULL,
  booked_at INTEGER NOT NULL
);
