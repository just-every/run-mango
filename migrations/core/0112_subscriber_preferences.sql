CREATE TABLE subscriber_preference_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  options_json TEXT NOT NULL CHECK (json_valid(options_json)),
  revision TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE subscriber_preferences (
  contact_id TEXT PRIMARY KEY NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  email_interval_days INTEGER NOT NULL DEFAULT 0 CHECK (email_interval_days IN (0, 7, 30)),
  paused_until INTEGER NOT NULL DEFAULT 0,
  revision TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE subscriber_topic_opt_outs (
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  topic TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  PRIMARY KEY (contact_id, sender, topic)
);

-- Keep a preference change between the final read and handoff/approval from
-- slipping past the existing transaction-time audience authority fence.
CREATE TRIGGER subscriber_preferences_insert AFTER INSERT ON subscriber_preferences
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;
CREATE TRIGGER subscriber_preferences_update AFTER UPDATE ON subscriber_preferences
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;

CREATE TRIGGER subscriber_preferences_contact_erased BEFORE DELETE ON contacts BEGIN
  DELETE FROM subscriber_topic_opt_outs WHERE contact_id=OLD.id;
  DELETE FROM subscriber_preferences WHERE contact_id=OLD.id;
END;
