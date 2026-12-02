-- Existing approvals retain the footer they were reviewed with.
ALTER TABLE campaign_revisions ADD COLUMN preference_link_enabled INTEGER NOT NULL DEFAULT 0 CHECK (preference_link_enabled IN (0, 1));

-- Unsubscribe-all from a preference link is a visible-link opt-out.
CREATE TRIGGER recipient_preference_link_unsubscribe AFTER UPDATE OF used_at ON public_action_tokens
WHEN NEW.purpose='subscriber-preferences' AND OLD.used_at IS NULL AND NEW.used_at IS NOT NULL BEGIN
  UPDATE recipient_steps SET message_unsubscribed_at=NEW.used_at, unsubscribe_method=NEW.used_method
  WHERE id=NEW.recipient_step_id AND (message_unsubscribed_at IS NULL OR NEW.used_at<message_unsubscribed_at
    OR (NEW.used_at=message_unsubscribed_at AND unsubscribe_method IS NULL));
END;
