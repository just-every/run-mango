-- Native drafts stay inert. Only one installation-wide welcome can accept
-- confirmations. Recipient identity, timers and outcomes stay in recipient_steps.
CREATE INDEX welcome_prior_consent ON consent_evidence(destination,channel,message_category,confirmed_at);
-- Keep the account binding out of operator activity and tool responses.
CREATE TABLE welcome_binding (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  delegation_id TEXT NOT NULL,
  provider_credential_digest TEXT NOT NULL
);
CREATE TABLE welcome_edits (
  previous_id TEXT PRIMARY KEY NOT NULL,
  replacement_id TEXT UNIQUE NOT NULL
);
CREATE TABLE welcome_runs (
  revision_id TEXT PRIMARY KEY NOT NULL,
  decision_id TEXT NOT NULL UNIQUE,
  delegation_id TEXT NOT NULL,
  review_digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('live','paused','retired')),
  version INTEGER NOT NULL,
  max_contacts INTEGER NOT NULL,
  daily_attempts INTEGER NOT NULL,
  open_generation INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX welcome_one_running ON welcome_runs((1)) WHERE state <> 'retired';
CREATE TABLE welcome_nodes (
  revision_id TEXT PRIMARY KEY NOT NULL,
  flow_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  delay_hours INTEGER NOT NULL,
  reconciliation_ms INTEGER NOT NULL,
  UNIQUE(flow_id,position)
);
-- Shared by successive revisions. Even an interrupted or locally deferred
-- attempt takes a slot. No identifying data or erased-recipient credits.
CREATE TABLE welcome_usage (
  utc_day INTEGER PRIMARY KEY,
  attempts INTEGER NOT NULL
);
CREATE TRIGGER welcome_attempt AFTER UPDATE OF transport_disposition ON recipient_steps
WHEN OLD.transport_disposition='queued' AND NEW.transport_disposition='handoff-unknown'
  AND EXISTS (SELECT 1 FROM welcome_nodes WHERE revision_id=NEW.revision_id)
BEGIN
  INSERT INTO welcome_usage(utc_day,attempts) VALUES(unixepoch()/86400,1)
    ON CONFLICT(utc_day) DO UPDATE SET attempts=attempts+1;
END;
