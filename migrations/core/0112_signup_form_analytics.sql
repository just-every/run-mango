-- Hosted email form impressions contain only coarse acquisition dimensions and
-- a one-form receipt. The consent link is severed on erasure; counts survive.
CREATE TABLE signup_form_views (
  id INTEGER PRIMARY KEY,
  receipt TEXT NOT NULL UNIQUE,
  experiment TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  variant TEXT NOT NULL CHECK (variant IN ('a','b')),
  device TEXT NOT NULL,
  page TEXT NOT NULL,
  source TEXT NOT NULL,
  viewed_at INTEGER NOT NULL,
  UNIQUE (experiment, ordinal)
);
CREATE INDEX signup_form_views_cohort ON signup_form_views(experiment,variant,id);

CREATE TABLE signup_form_events (
  hour INTEGER NOT NULL,
  device TEXT NOT NULL,
  page TEXT NOT NULL,
  source TEXT NOT NULL,
  experiment TEXT NOT NULL,
  variant TEXT NOT NULL,
  kind TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count > 0),
  PRIMARY KEY (hour,device,page,source,experiment,variant,kind)
);

CREATE TABLE signup_form_captures (
  id TEXT PRIMARY KEY NOT NULL,
  evidence_id TEXT UNIQUE REFERENCES consent_evidence(id) ON DELETE SET NULL,
  view_id INTEGER REFERENCES signup_form_views(id),
  device TEXT NOT NULL,
  page TEXT NOT NULL,
  source TEXT NOT NULL,
  confirmed_at INTEGER,
  confirmation_required INTEGER NOT NULL,
  resubscribe INTEGER NOT NULL CHECK (resubscribe IN (0,1))
);
CREATE INDEX signup_form_captures_view ON signup_form_captures(view_id,confirmed_at);

CREATE TRIGGER signup_form_capture_confirmation
AFTER UPDATE OF confirmed_at ON consent_evidence
WHEN OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL
BEGIN
  UPDATE signup_form_captures SET confirmed_at=NEW.confirmed_at WHERE evidence_id=NEW.id;
END;
