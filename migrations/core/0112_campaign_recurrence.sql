CREATE TABLE campaign_recurrences (
  source_campaign_id TEXT NOT NULL PRIMARY KEY REFERENCES campaigns(id),
  cadence TEXT NOT NULL CHECK (cadence IN ('daily', 'weekly', 'monthly')),
  timezone TEXT NOT NULL,
  anchor_day INTEGER NOT NULL,
  next_local_send TEXT NOT NULL,
  next_send_at INTEGER NOT NULL,
  prepare_at INTEGER NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  paused_reason TEXT CHECK (paused_reason IN ('source-unavailable', 'email-too-large')),
  generation INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX campaign_recurrences_due_idx ON campaign_recurrences (enabled, prepare_at, source_campaign_id);

CREATE TABLE campaign_recurrence_drafts (
  source_campaign_id TEXT NOT NULL REFERENCES campaign_recurrences(source_campaign_id),
  send_at INTEGER NOT NULL,
  campaign_id TEXT NOT NULL UNIQUE REFERENCES campaigns(id),
  PRIMARY KEY (source_campaign_id, send_at)
);
