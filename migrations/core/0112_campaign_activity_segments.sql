CREATE INDEX recipient_steps_segment_activity_idx ON recipient_steps (contact_id, campaign_id);
--> statement-breakpoint
CREATE INDEX recipient_steps_segment_sent_idx ON recipient_steps (campaign_id, COALESCE(handed_off_at, provider_accepted_at, delivered_at));
