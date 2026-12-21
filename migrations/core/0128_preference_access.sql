-- One current generation per native handoff. No address, preference or usable
-- reference is stored. The foreign key removes the binding even on .34.
CREATE TABLE preference_access (
  evidence TEXT NOT NULL REFERENCES consent_evidence(id) ON DELETE CASCADE,
  sponsor TEXT NOT NULL, agent TEXT NOT NULL, consent TEXT NOT NULL,
  generation TEXT NOT NULL UNIQUE, locator TEXT NOT NULL UNIQUE, request_digest TEXT NOT NULL,
  granted_at INTEGER NOT NULL, ended TEXT,
  PRIMARY KEY(evidence,sponsor,agent)
);
CREATE INDEX preference_access_live ON preference_access(agent) WHERE ended IS NULL;

-- Retire on the write, including changes made by a retained older Worker.
-- Pause is reversible. Removing a revocation from a later policy is not.
CREATE TRIGGER preference_policy AFTER UPDATE OF envelope ON agent_door_state BEGIN
  UPDATE preference_access SET ended='policy' WHERE ended IS NULL AND (
    json_extract(NEW.envelope,'$.business') IS NOT json_extract(OLD.envelope,'$.business')
    OR json_extract(NEW.envelope,'$.iss') IS NOT json_extract(OLD.envelope,'$.iss')
    OR json_extract(NEW.envelope,'$.sub') IS NOT json_extract(OLD.envelope,'$.sub')
    OR json_extract(NEW.envelope,'$.aud') IS NOT json_extract(OLD.envelope,'$.aud')
    OR agent IN (SELECT value FROM json_each(NEW.envelope,'$.revoked.agents'))
    OR consent IN (SELECT value FROM json_each(NEW.envelope,'$.revoked.consents')));
END;
CREATE TRIGGER preference_stop AFTER UPDATE ON bs_settings
WHEN NEW.stopped=1 OR json_extract(NEW.document,'$.business') IS NOT json_extract(OLD.document,'$.business')
BEGIN
  UPDATE preference_access SET ended='stop' WHERE ended IS NULL;
END;
CREATE TRIGGER preference_agent AFTER UPDATE OF sponsor,revoked ON agent_door_agents
WHEN NEW.revoked<>0 OR NEW.sponsor<>OLD.sponsor BEGIN
  UPDATE preference_access SET ended='agent' WHERE agent=OLD.id AND ended IS NULL;
END;
CREATE TRIGGER preference_initial_role AFTER INSERT ON operator_product_roles
WHEN NEW.role<>'owner' BEGIN
  UPDATE preference_access SET ended='role' WHERE sponsor=NEW.operator_id AND ended IS NULL;
END;
CREATE TRIGGER preference_role AFTER UPDATE OF role ON operator_product_roles
WHEN NEW.role<>'owner' BEGIN
  UPDATE preference_access SET ended='role' WHERE sponsor=NEW.operator_id AND ended IS NULL;
END;
CREATE TRIGGER preference_operator AFTER UPDATE OF role,status ON oa_operators
WHEN NEW.role<>'owner' OR NEW.status<>'active' BEGIN
  UPDATE preference_access SET ended='operator' WHERE sponsor=NEW.id AND ended IS NULL;
END;
CREATE TRIGGER preference_attachment AFTER UPDATE ON consent_evidence
WHEN NEW.contact_id IS NOT OLD.contact_id OR NEW.destination IS NOT OLD.destination
  OR NEW.channel IS NOT OLD.channel OR NEW.brand_or_legal_sender IS NOT OLD.brand_or_legal_sender
  OR NEW.message_category IS NOT OLD.message_category OR NEW.created_at IS NOT OLD.created_at
BEGIN
  UPDATE preference_access SET ended='attachment' WHERE evidence=OLD.id AND ended IS NULL;
END;
CREATE TRIGGER preference_detached AFTER DELETE ON contact_email_addresses BEGIN
  UPDATE preference_access SET ended='attachment' WHERE ended IS NULL AND evidence IN
    (SELECT id FROM consent_evidence WHERE contact_id=OLD.contact_id AND destination=OLD.email);
END;

CREATE TRIGGER preference_moved AFTER UPDATE OF id,contact_id,email ON contact_email_addresses
WHEN NEW.id IS NOT OLD.id OR NEW.contact_id IS NOT OLD.contact_id OR NEW.email IS NOT OLD.email BEGIN
  UPDATE preference_access SET ended='attachment' WHERE ended IS NULL AND evidence IN
    (SELECT id FROM consent_evidence WHERE contact_id=OLD.contact_id AND destination=OLD.email);
END;
CREATE TRIGGER preference_merged AFTER INSERT ON contact_merges BEGIN
  UPDATE preference_access SET ended='merge' WHERE ended IS NULL AND evidence IN
    (SELECT id FROM consent_evidence WHERE contact_id IN (NEW.survivor_contact_id,NEW.merged_contact_id));
END;

-- Generation IDs alone cannot resolve a subscriber or authorize a read.
CREATE TRIGGER preference_ended AFTER UPDATE OF ended ON preference_access
WHEN OLD.ended IS NULL AND NEW.ended IS NOT NULL
  -- Native activity writes are fenced during erasure. Never block Stop or
  -- revocation on that fence. The door still records its own authority change.
  AND NOT EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending')
BEGIN
  INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
  VALUES(lower(hex(randomblob(16))),'preference-end:'||NEW.generation,'setting',NEW.agent,
    'preference.ended',CASE WHEN NEW.ended='withdrawn' THEN 'operator' ELSE 'system' END,
    CASE WHEN NEW.ended='withdrawn' THEN NEW.sponsor ELSE 'mango' END,
    json_object('generation',NEW.generation,'reason',NEW.ended),unixepoch()*1000,unixepoch()*1000);
END;
CREATE TRIGGER preference_granted AFTER INSERT ON preference_access BEGIN
  INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
  VALUES(lower(hex(randomblob(16))),'preference-start:'||NEW.generation,'setting',NEW.agent,
    'preference.continued','operator',NEW.sponsor,json_object('generation',NEW.generation),NEW.granted_at,NEW.granted_at);
END;
