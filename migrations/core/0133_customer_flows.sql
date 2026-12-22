-- The owner's recorded reason to write to customers, and the flows that rely
-- on it. A reason is evidence, not newsletter consent. It never changes a
-- subscription. Wording, coverage and limits are fixed once recorded.
CREATE TABLE customer_reasons (
  id TEXT PRIMARY KEY NOT NULL,
  business TEXT NOT NULL,
  words TEXT NOT NULL,
  covers TEXT NOT NULL,
  shown TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('service','marketing')),
  triggers_json TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_credential_digest TEXT NOT NULL,
  recorded_by TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  withdrawn_by TEXT,
  withdrawn_at INTEGER
);
-- An erasure may still remove a person named in the owner's words.
CREATE TRIGGER customer_reason_fixed BEFORE UPDATE ON customer_reasons
WHEN NOT EXISTS(SELECT 1 FROM audience_erasure_guard WHERE value=1) AND (NEW.id<>OLD.id OR NEW.business<>OLD.business OR NEW.words<>OLD.words OR NEW.covers<>OLD.covers
  OR NEW.shown<>OLD.shown OR NEW.kind<>OLD.kind OR NEW.triggers_json<>OLD.triggers_json
  OR NEW.limits_json<>OLD.limits_json OR NEW.recorded_by<>OLD.recorded_by OR NEW.recorded_at<>OLD.recorded_at
  OR (OLD.withdrawn_at IS NOT NULL AND NEW.withdrawn_at IS NOT OLD.withdrawn_at))
BEGIN
  SELECT RAISE(ABORT,'CUSTOMER_REASON_FIXED');
END;
CREATE TABLE customer_flow_runs (
  revision_id TEXT PRIMARY KEY NOT NULL,
  decision_id TEXT NOT NULL UNIQUE,
  reason_id TEXT NOT NULL REFERENCES customer_reasons(id),
  trigger_key TEXT NOT NULL,
  review_digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('live','paused','retired')),
  version INTEGER NOT NULL,
  max_contacts INTEGER NOT NULL,
  open_generation INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  enroll_until INTEGER NOT NULL,
  ends_at INTEGER NOT NULL
);
CREATE INDEX customer_flow_runs_reason ON customer_flow_runs(reason_id);
-- Recipients, timers and outcomes stay in recipient_steps. The instant of the
-- event or date that began a person's path is campaign_revision_candidates.matched_at.
-- due_hours counts from that instant, never from the previous message.
CREATE TABLE customer_flow_nodes (
  revision_id TEXT PRIMARY KEY NOT NULL,
  flow_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  due_hours INTEGER NOT NULL,
  reconciliation_ms INTEGER NOT NULL,
  UNIQUE(flow_id,position)
);
-- Attempts per reason and UTC day survive a pause, a refusal and an erasure.
CREATE TABLE customer_flow_usage (
  reason_id TEXT NOT NULL,
  utc_day INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  PRIMARY KEY(reason_id,utc_day)
);
CREATE TRIGGER customer_flow_attempt AFTER UPDATE OF transport_disposition ON recipient_steps
WHEN OLD.transport_disposition='queued' AND NEW.transport_disposition='handoff-unknown'
  AND EXISTS (SELECT 1 FROM customer_flow_nodes WHERE revision_id=NEW.revision_id)
BEGIN
  INSERT INTO customer_flow_usage(reason_id,utc_day,attempts)
    SELECT w.reason_id,unixepoch()/86400,1 FROM customer_flow_nodes n JOIN customer_flow_runs w ON w.revision_id=n.flow_id
    WHERE n.revision_id=NEW.revision_id
    ON CONFLICT(reason_id,utc_day) DO UPDATE SET attempts=attempts+1;
END;
-- Pacing returns a message before it reaches the provider. It is not an attempt.
CREATE TRIGGER customer_flow_attempt_returned AFTER UPDATE OF attempt_count ON recipient_steps
WHEN NEW.attempt_count<OLD.attempt_count AND OLD.transport_disposition='handoff-unknown'
  AND EXISTS (SELECT 1 FROM customer_flow_nodes WHERE revision_id=NEW.revision_id)
BEGIN
  UPDATE customer_flow_usage SET attempts=max(0,attempts-1) WHERE utc_day=unixepoch()/86400
    AND reason_id=(SELECT w.reason_id FROM customer_flow_nodes n JOIN customer_flow_runs w ON w.revision_id=n.flow_id WHERE n.revision_id=NEW.revision_id);
END;
CREATE INDEX source_activities_kind_occurred ON source_activities(kind,occurred_at);
CREATE INDEX source_activities_state_occurred ON source_activities(state,occurred_at) WHERE state<>'recorded';
CREATE INDEX contact_history_property_key ON contact_history(json_extract(detail,'$.key'),contact_id,occurred_at)
  WHERE kind='property-change';
