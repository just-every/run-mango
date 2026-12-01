ALTER TABLE contacts ADD COLUMN email_time_zone TEXT;
ALTER TABLE contacts ADD COLUMN email_time_zone_source TEXT;
ALTER TABLE contacts ADD COLUMN email_time_zone_recorded_at INTEGER;

CREATE TRIGGER email_time_zone_audience_generation
AFTER UPDATE OF email_time_zone, email_time_zone_source, email_time_zone_recorded_at ON contacts
WHEN NEW.email_time_zone IS NOT OLD.email_time_zone
  OR NEW.email_time_zone_source IS NOT OLD.email_time_zone_source
  OR NEW.email_time_zone_recorded_at IS NOT OLD.email_time_zone_recorded_at
BEGIN
  UPDATE audience_source_authority SET generation=generation+1 WHERE id=1;
END;

ALTER TABLE campaign_steps ADD COLUMN schedule_mode TEXT NOT NULL DEFAULT 'fixed'
  CHECK (schedule_mode IN ('fixed', 'recipient-local'));
ALTER TABLE campaign_steps ADD COLUMN dispatch_at INTEGER;
ALTER TABLE campaign_steps ADD COLUMN dispatch_until INTEGER;

ALTER TABLE recipient_steps ADD COLUMN scheduled_at INTEGER;
