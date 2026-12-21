-- Local authority only. A position belongs to just one random delegation.
-- Never compact the positions or retarget one after consent changes.
CREATE TABLE welcome_readers (
  manager TEXT NOT NULL,
  grant_digest TEXT NOT NULL,
  position INTEGER NOT NULL,
  business TEXT NOT NULL,
  evidence_id TEXT NOT NULL REFERENCES consent_evidence(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  address_id TEXT NOT NULL REFERENCES contact_email_addresses(id) ON DELETE CASCADE,
  destination_hash TEXT NOT NULL,
  PRIMARY KEY(grant_digest, position)
);
CREATE INDEX welcome_reader_manager ON welcome_readers(manager);
CREATE INDEX welcome_reader_contact ON welcome_readers(contact_id);
CREATE INDEX welcome_reader_evidence ON welcome_readers(evidence_id);
CREATE INDEX welcome_reader_address ON welcome_readers(address_id);
CREATE INDEX welcome_reader_destination ON welcome_readers(destination_hash);

-- A later re-subscription or removal of a block cannot restore membership,
-- even if no read happened during the withdrawal.
CREATE TRIGGER welcome_reader_consent AFTER UPDATE ON consent_evidence
BEGIN
  DELETE FROM welcome_readers WHERE evidence_id=OLD.id;
END;
CREATE TRIGGER welcome_reader_contact_changed AFTER UPDATE OF email_status,merge_lock ON contacts
WHEN NEW.email_status<>'subscribed' OR NEW.merge_lock IS NOT NULL
BEGIN
  DELETE FROM welcome_readers WHERE contact_id=OLD.id;
END;
CREATE TRIGGER welcome_reader_address_changed AFTER UPDATE ON contact_email_addresses
WHEN NEW.channel_status<>'subscribed' OR NEW.email<>OLD.email OR NEW.contact_id<>OLD.contact_id
BEGIN
  DELETE FROM welcome_readers WHERE address_id=OLD.id;
END;
CREATE TRIGGER welcome_reader_topic AFTER INSERT ON subscriber_topic_opt_outs
WHEN NEW.topic='newsletter'
BEGIN
  DELETE FROM welcome_readers WHERE contact_id=NEW.contact_id
    AND evidence_id IN (SELECT id FROM consent_evidence WHERE contact_id=NEW.contact_id AND brand_or_legal_sender=NEW.sender);
END;
CREATE TRIGGER welcome_reader_suppression AFTER INSERT ON contact_suppressions
WHEN NEW.channel='email'
BEGIN
  DELETE FROM welcome_readers WHERE destination_hash=NEW.destination_hash;
END;
CREATE TRIGGER welcome_reader_opt_out AFTER INSERT ON surviving_opt_outs
WHEN NEW.channel='email'
BEGIN
  DELETE FROM welcome_readers WHERE destination_hash=NEW.destination_hash;
END;
CREATE TRIGGER welcome_reader_stop AFTER UPDATE OF stopped ON bs_settings
WHEN NEW.stopped=1
BEGIN
  DELETE FROM welcome_readers;
END;
