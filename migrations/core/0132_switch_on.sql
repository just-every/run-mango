-- "Before you switch on": what a manager would have sent, beside what went out.
-- Nothing here is read by approval, scheduling, enrolment, consent or dispatch.
CREATE TABLE switchon_proposals (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  ref TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('issue','welcome')),
  subject TEXT NOT NULL,
  words TEXT NOT NULL,
  audience TEXT NOT NULL,
  campaign_id TEXT,
  would_from INTEGER NOT NULL,
  would_to INTEGER NOT NULL,
  counted INTEGER NOT NULL CHECK(counted IN (0,1)),
  stated_people INTEGER,
  note TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  UNIQUE(agent_id, ref)
);
CREATE INDEX switchon_proposals_time ON switchon_proposals(would_to);

-- The people a proposal would have reached, by Mango's own address record.
CREATE TABLE switchon_people (
  proposal_id TEXT NOT NULL REFERENCES switchon_proposals(id) ON DELETE CASCADE,
  address_id TEXT NOT NULL REFERENCES contact_email_addresses(id) ON DELETE CASCADE,
  would_at INTEGER NOT NULL,
  PRIMARY KEY(proposal_id, address_id)
);
CREATE INDEX switchon_people_address ON switchon_people(address_id);

CREATE TABLE switchon_needs (
  agent_id TEXT PRIMARY KEY NOT NULL,
  agent_name TEXT NOT NULL,
  needs_json TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);

-- Sends made outside Mango. They never enter Mango's own sent counts.
CREATE TABLE switchon_loads (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL,
  file_name TEXT NOT NULL,
  loaded_by TEXT NOT NULL,
  archive_id TEXT,
  from_at INTEGER,
  to_at INTEGER,
  complete INTEGER NOT NULL CHECK(complete IN (0,1)),
  rows_read INTEGER NOT NULL,
  rows_kept INTEGER NOT NULL,
  rows_repeated INTEGER NOT NULL,
  rows_bad INTEGER NOT NULL,
  not_in_mango INTEGER NOT NULL,
  report_json TEXT NOT NULL,
  loaded_at INTEGER NOT NULL
);

CREATE TABLE switchon_messages (
  id TEXT PRIMARY KEY NOT NULL,
  load_id TEXT NOT NULL REFERENCES switchon_loads(id) ON DELETE CASCADE,
  campaign TEXT NOT NULL,
  subject TEXT NOT NULL
);
CREATE INDEX switchon_messages_load ON switchon_messages(load_id);

-- One row per outside copy. An address Mango does not hold is counted, never kept.
CREATE TABLE switchon_copies (
  load_id TEXT NOT NULL REFERENCES switchon_loads(id) ON DELETE CASCADE,
  row_key TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES switchon_messages(id) ON DELETE CASCADE,
  sent_at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('accepted','rejected','unknown')),
  address_id TEXT REFERENCES contact_email_addresses(id) ON DELETE SET NULL,
  PRIMARY KEY(load_id, row_key)
);
CREATE INDEX switchon_copies_key ON switchon_copies(row_key);
CREATE INDEX switchon_copies_address ON switchon_copies(address_id);
CREATE INDEX switchon_copies_message ON switchon_copies(message_id);
CREATE INDEX switchon_copies_time ON switchon_copies(sent_at);

-- Erasure keeps the anonymous count of a copy and nothing that finds the person again.
CREATE TRIGGER switchon_copy_erased BEFORE DELETE ON contact_email_addresses
BEGIN
  DELETE FROM switchon_copies WHERE address_id=OLD.id AND EXISTS (
    SELECT 1 FROM switchon_copies o WHERE o.row_key=switchon_copies.row_key AND o.rowid<switchon_copies.rowid);
  UPDATE switchon_copies SET row_key='erased:'||lower(hex(randomblob(16))),address_id=NULL WHERE address_id=OLD.id;
END;
