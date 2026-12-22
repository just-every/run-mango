-- Newsletters and campaigns through the company's own Run Edit Run relay.
-- One row: what the relay last said about the owner's switch, and whether the owner was asked.
CREATE TABLE company_mail_state (
  id INTEGER PRIMARY KEY NOT NULL CHECK(id=1),
  outside TEXT NOT NULL CHECK(outside IN ('on','off')),
  checked_at INTEGER NOT NULL,
  asked_at INTEGER
);
-- A relay limit holds one route, so the people behind it keep their own daily allowance.
CREATE TABLE company_mail_holds (
  route TEXT PRIMARY KEY NOT NULL CHECK(route IN ('outside','list')),
  held_until INTEGER NOT NULL,
  reason TEXT NOT NULL,
  long_limits INTEGER NOT NULL DEFAULT 0
);
-- What Mango and the relay know about one saved address. The address itself is not copied.
-- destination_hash: the key under which a blocked address's recorded reasons are kept.
-- opt_out_seen_at: when the person stopped, as the relay reported it. opt_out_settled_at: both sides hold it.
CREATE TABLE company_mail_addresses (
  address_id TEXT PRIMARY KEY NOT NULL REFERENCES contact_email_addresses(id) ON DELETE CASCADE,
  destination_hash TEXT,
  subscriber INTEGER,
  subscriber_checked_at INTEGER,
  opt_out_checked_at INTEGER,
  opt_out_seen_at INTEGER,
  opt_out_settled_at INTEGER
);
CREATE INDEX company_mail_addresses_opt_out_checked ON company_mail_addresses(opt_out_checked_at);
CREATE INDEX contact_email_addresses_stopped ON contact_email_addresses(channel_status_at)
  WHERE channel_status IN ('unsubscribed','suppressed');
-- What the relay took for one recipient, and what it later said became of it.
-- recipient_step_id names a recipient_steps row, which Mango never deletes. It has no
-- foreign key: beside the cascade of address_id, one would make the restore of a
-- backup from before 0093 refuse that file's backfill of recipient_steps.
CREATE TABLE company_mail_sends (
  recipient_step_id TEXT PRIMARY KEY NOT NULL,
  address_id TEXT REFERENCES contact_email_addresses(id) ON DELETE CASCADE,
  route TEXT NOT NULL CHECK(route IN ('outside','list')),
  message_key TEXT NOT NULL,
  accepted_at INTEGER NOT NULL,
  message_id TEXT,
  outcome TEXT CHECK(outcome IS NULL OR outcome IN ('accepted','handed_on','refused','unconfirmed')),
  reason TEXT,
  checked_at INTEGER
);
CREATE INDEX company_mail_sends_open ON company_mail_sends(checked_at)
  WHERE outcome='accepted' AND message_id IS NOT NULL;
CREATE INDEX company_mail_sends_address ON company_mail_sends(address_id);
