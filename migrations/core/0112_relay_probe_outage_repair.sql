-- Up to 0.5.1, an installation whose mailer was RER's relay (MAIL_PROVIDER=rer) paused email at its first Cron tick:
-- the relay offers no health probe, and the probe path recorded "nothing observed" as an outage with this exact text,
-- which no other path writes. That pause refused every sign-in link and confirmation. Recover those outages as
-- recoverProvider does, drop their never-attempted notices and the unreachable health row the same probe wrote.
UPDATE campaign_channel_pauses SET resumed_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000, updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE channel = 'email' AND reason = 'provider-outage' AND resumed_at IS NULL
  AND EXISTS (SELECT 1 FROM provider_outages o WHERE o.adapter = 'mail.sender.v1' AND o.channel = 'email'
    AND o.state IN ('observing', 'paused') AND o.last_error = 'Authenticated provider probe unavailable.');

DELETE FROM provider_outage_notifications WHERE state = 'pending' AND attempt_count = 0
  AND outage_id IN (SELECT id FROM provider_outages WHERE adapter = 'mail.sender.v1' AND channel = 'email'
    AND state IN ('observing', 'paused') AND last_error = 'Authenticated provider probe unavailable.');

DELETE FROM provider_health WHERE adapter = 'mail.sender.v1' AND channel = 'email' AND reachable = 0 AND code = 'provider-health-unavailable'
  AND EXISTS (SELECT 1 FROM provider_outages o WHERE o.adapter = 'mail.sender.v1' AND o.channel = 'email'
    AND o.state IN ('observing', 'paused') AND o.last_error = 'Authenticated provider probe unavailable.');

UPDATE provider_outages SET state = 'recovered', recovered_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000, updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE adapter = 'mail.sender.v1' AND channel = 'email' AND state IN ('observing', 'paused')
  AND last_error = 'Authenticated provider probe unavailable.';
