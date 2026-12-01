CREATE INDEX recipient_steps_engagement_contact ON recipient_steps(contact_id);
CREATE INDEX contact_merges_engagement_survivor ON contact_merges(survivor_contact_id);
CREATE INDEX sms_inbound_engagement_contact_time ON sms_inbound_receipts(contact_id,occurred_at);

-- Approval and final handoff already fence source changes with this generation.
-- Commerce and imported engagement have their own existing authority triggers.
CREATE TRIGGER engagement_click_insert AFTER INSERT ON link_click_facts WHEN NEW.automated=0
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;
CREATE TRIGGER engagement_click_update AFTER UPDATE OF occurred_at,automated,recipient_step_id ON link_click_facts WHEN OLD.automated=0 OR NEW.automated=0
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;
CREATE TRIGGER engagement_click_delete AFTER DELETE ON link_click_facts WHEN OLD.automated=0
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;

CREATE TRIGGER engagement_form_insert AFTER INSERT ON consent_evidence WHEN NEW.capture_method IN ('hosted-signup-form','embedded-signup-form','kiosk')
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;
CREATE TRIGGER engagement_form_update AFTER UPDATE OF contact_id,occurred_at,capture_method ON consent_evidence
WHEN OLD.capture_method IN ('hosted-signup-form','embedded-signup-form','kiosk') OR NEW.capture_method IN ('hosted-signup-form','embedded-signup-form','kiosk')
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;
CREATE TRIGGER engagement_form_delete AFTER DELETE ON consent_evidence WHEN OLD.capture_method IN ('hosted-signup-form','embedded-signup-form','kiosk')
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;

CREATE TRIGGER engagement_reply_insert AFTER INSERT ON sms_inbound_receipts WHEN NEW.action<>'opt-out'
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;
CREATE TRIGGER engagement_reply_update AFTER UPDATE OF contact_id,occurred_at,action ON sms_inbound_receipts WHEN OLD.action<>'opt-out' OR NEW.action<>'opt-out'
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;
CREATE TRIGGER engagement_reply_delete AFTER DELETE ON sms_inbound_receipts WHEN OLD.action<>'opt-out'
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;

CREATE TRIGGER engagement_merge_insert AFTER INSERT ON contact_merges
BEGIN UPDATE audience_source_authority SET generation=generation+1 WHERE id=1; END;
