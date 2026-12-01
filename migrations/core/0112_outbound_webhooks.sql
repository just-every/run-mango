-- Local connection authority and delivery history. Account archives exclude these tables.
CREATE TABLE outbound_webhook_subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  url TEXT NOT NULL,
  events_json TEXT NOT NULL,
  secret_cipher TEXT,
  created_at INTEGER NOT NULL,
  disabled_at INTEGER
);
CREATE UNIQUE INDEX outbound_webhook_active_url ON outbound_webhook_subscriptions(url) WHERE disabled_at IS NULL;

CREATE TABLE outbound_webhook_events (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  type TEXT NOT NULL,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  occurred_at INTEGER NOT NULL,
  queued_at INTEGER NOT NULL DEFAULT (unixepoch('now')*1000),
  detail_json TEXT NOT NULL
);
CREATE INDEX outbound_webhook_event_contact ON outbound_webhook_events(contact_id);
CREATE INDEX outbound_webhook_event_age ON outbound_webhook_events(queued_at);

CREATE TABLE outbound_webhook_deliveries (
  id INTEGER PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES outbound_webhook_subscriptions(id),
  event_id TEXT NOT NULL REFERENCES outbound_webhook_events(id) ON DELETE CASCADE,
  next_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','delivered','expired','disabled')),
  UNIQUE(event_id,subscription_id)
);
CREATE INDEX outbound_webhook_due ON outbound_webhook_deliveries(next_at,id) WHERE state='pending';
CREATE INDEX outbound_webhook_expiry ON outbound_webhook_deliveries(expires_at) WHERE state='pending';
CREATE INDEX outbound_webhook_subscription_deliveries ON outbound_webhook_deliveries(subscription_id,id DESC);

CREATE TABLE outbound_webhook_attempts (
  delivery_id INTEGER NOT NULL REFERENCES outbound_webhook_deliveries(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  http_status INTEGER,
  outcome TEXT NOT NULL,
  PRIMARY KEY(delivery_id,number)
);
CREATE INDEX outbound_webhook_started ON outbound_webhook_attempts(delivery_id) WHERE outcome='started';

-- Source writes and the outbox commit together. Live subscriptions select events
-- at ingest time. Restoring historical rows does not fire the source triggers.
CREATE VIEW outbound_webhook_ingress AS
  SELECT type,contact_id,occurred_at,detail_json FROM outbound_webhook_events;
CREATE TRIGGER outbound_webhook_enqueue INSTEAD OF INSERT ON outbound_webhook_ingress
WHEN NEW.contact_id IS NOT NULL AND EXISTS(
  SELECT 1 FROM outbound_webhook_subscriptions s, json_each(s.events_json) choice
  WHERE s.disabled_at IS NULL AND choice.value=NEW.type
)
BEGIN
  INSERT INTO outbound_webhook_events(type,contact_id,occurred_at,detail_json)
  VALUES(NEW.type,NEW.contact_id,COALESCE(NEW.occurred_at,unixepoch('now')*1000),NEW.detail_json);
END;
CREATE TRIGGER outbound_webhook_fan_out AFTER INSERT ON outbound_webhook_events
BEGIN
  INSERT INTO outbound_webhook_deliveries(subscription_id,event_id,next_at,expires_at)
  SELECT s.id,NEW.id,NEW.queued_at,NEW.queued_at+86400000
  FROM outbound_webhook_subscriptions s, json_each(s.events_json) choice
  WHERE s.disabled_at IS NULL AND choice.value=NEW.type;
END;

CREATE TRIGGER outbound_webhook_email_subscribed AFTER UPDATE OF email_status ON contacts
WHEN OLD.email_status<>'subscribed' AND NEW.email_status='subscribed' AND NEW.merge_lock IS NULL
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('subscribed',NEW.id,NEW.email_status_at,json_object('channel','email'));
END;
CREATE TRIGGER outbound_webhook_email_subscription_created AFTER INSERT ON contacts
WHEN NEW.email_status='subscribed'
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('subscribed',NEW.id,NEW.email_status_at,json_object('channel','email'));
END;
CREATE TRIGGER outbound_webhook_sms_subscribed AFTER UPDATE OF sms_status ON contacts
WHEN OLD.sms_status<>'subscribed' AND NEW.sms_status='subscribed' AND NEW.merge_lock IS NULL
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('subscribed',NEW.id,NEW.sms_status_at,json_object('channel','sms'));
END;
CREATE TRIGGER outbound_webhook_sms_subscription_created AFTER INSERT ON contacts
WHEN NEW.sms_status='subscribed'
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('subscribed',NEW.id,NEW.sms_status_at,json_object('channel','sms'));
END;
CREATE TRIGGER outbound_webhook_email_unsubscribed AFTER UPDATE OF channel_status ON contact_email_addresses
WHEN OLD.channel_status<>'unsubscribed' AND NEW.channel_status='unsubscribed' AND NEW.contact_id=OLD.contact_id
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('unsubscribed',NEW.contact_id,NEW.channel_status_at,json_object('channel','email'));
END;
CREATE TRIGGER outbound_webhook_sms_unsubscribed AFTER UPDATE OF channel_status ON contact_phones
WHEN OLD.channel_status<>'unsubscribed' AND NEW.channel_status='unsubscribed' AND NEW.contact_id=OLD.contact_id
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('unsubscribed',NEW.contact_id,NEW.channel_status_at,json_object('channel','sms'));
END;
CREATE TRIGGER outbound_webhook_confirmed AFTER UPDATE OF confirmed_at ON consent_evidence
WHEN OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL AND NEW.confirmation_required=1
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('confirmed',NEW.contact_id,NEW.confirmed_at,json_object('channel',NEW.channel));
END;
CREATE TRIGGER outbound_webhook_form_submitted AFTER INSERT ON consent_evidence
WHEN NEW.capture_method IN ('hosted-signup-form','embedded-signup-form','kiosk')
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('form.submitted',NEW.contact_id,NEW.occurred_at,json_object('channel',NEW.channel,'form',NEW.capture_method));
END;
CREATE TRIGGER outbound_webhook_message_sent AFTER UPDATE OF provider_accepted_at ON recipient_steps
WHEN OLD.provider_accepted_at IS NULL AND NEW.provider_accepted_at IS NOT NULL
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('message.sent',NEW.contact_id,NEW.provider_accepted_at,
    json_object('channel',NEW.channel,'campaignId',NEW.campaign_id,'stepId',NEW.step_id,'recipientStepId',NEW.id));
END;
CREATE TRIGGER outbound_webhook_clicked AFTER INSERT ON link_click_facts
WHEN NEW.automated=0
BEGIN
  INSERT INTO outbound_webhook_ingress
  SELECT 'clicked',contact_id,NEW.occurred_at,json_object('channel',channel,'campaignId',campaign_id,'stepId',step_id,'recipientStepId',id)
  FROM recipient_steps WHERE id=NEW.recipient_step_id;
END;
CREATE TRIGGER outbound_webhook_custom_conversion AFTER INSERT ON source_records
WHEN NEW.source_type='conversion-event' AND json_extract(NEW.payload,'$.kind')='conversion'
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('converted',NEW.contact_id,NEW.occurred_at,json_object('source','custom'));
END;
CREATE TRIGGER outbound_webhook_paid_order AFTER INSERT ON commerce_orders
WHEN NEW.qualifying=1
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('converted',NEW.contact_id,NEW.purchased_at,json_object('source','placed-order'));
END;
CREATE TRIGGER outbound_webhook_order_became_paid AFTER UPDATE OF was_qualifying ON commerce_orders
WHEN OLD.was_qualifying=0 AND NEW.was_qualifying=1
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('converted',NEW.contact_id,NEW.purchased_at,json_object('source','placed-order'));
END;
CREATE TRIGGER outbound_webhook_flow_entered AFTER INSERT ON woocommerce_flow_enrollments
WHEN NEW.state='entered'
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('flow.entered',NEW.contact_id,NEW.occurred_at,json_object('flowRevisionId',NEW.revision_id));
END;
CREATE TRIGGER outbound_webhook_flow_exited AFTER UPDATE OF state ON woocommerce_flow_enrollments
WHEN OLD.state='entered' AND NEW.state='completed'
BEGIN
  INSERT INTO outbound_webhook_ingress VALUES('flow.exited',NEW.contact_id,NEW.completed_at,json_object('flowRevisionId',NEW.revision_id));
END;
