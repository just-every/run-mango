-- "Never write to me again", said to the company as a whole. The address itself is
-- never stored here, only this installation's hash of it, so the wish outlives the
-- contact and its erasure like the opt-outs recorded beside it.
CREATE TABLE reader_stops (
  destination_hash TEXT PRIMARY KEY NOT NULL,
  id TEXT NOT NULL UNIQUE,
  asked_at INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL,
  asked_how TEXT NOT NULL,
  recorded_by TEXT NOT NULL
);
CREATE INDEX reader_stops_asked ON reader_stops(asked_at);

-- A reader's move to another address. 'owner' waits for the owner's yes, 'confirm'
-- for the click in the new inbox. The reader's own contact stays the same one.
CREATE TABLE reader_address_changes (
  id TEXT PRIMARY KEY NOT NULL,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  from_email TEXT NOT NULL,
  to_email TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('owner','confirm','done','refused','ended')),
  reason TEXT NOT NULL,
  evidence_id TEXT UNIQUE,
  requested_by TEXT NOT NULL,
  decided_by TEXT,
  requested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX reader_address_changes_contact ON reader_address_changes(contact_id, requested_at);
CREATE INDEX reader_address_changes_open ON reader_address_changes(state) WHERE state IN ('owner','confirm');
