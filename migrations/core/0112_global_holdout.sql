CREATE TABLE global_holdouts (
  id INTEGER PRIMARY KEY,
  seed TEXT NOT NULL UNIQUE,
  percentage INTEGER NOT NULL CHECK (percentage BETWEEN 1 AND 100),
  started_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL CHECK (ends_at >= started_at)
);

CREATE TABLE global_holdout_contacts (
  holdout_id INTEGER NOT NULL REFERENCES global_holdouts(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (holdout_id, contact_id)
);

CREATE INDEX global_holdout_contacts_contact ON global_holdout_contacts (contact_id);
