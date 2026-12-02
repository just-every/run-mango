CREATE INDEX recipient_steps_calendar_occurrence_idx ON recipient_steps (
  revision_id, step_id, COALESCE(handed_off_at, provider_accepted_at, delivered_at)
) WHERE COALESCE(handed_off_at, provider_accepted_at, delivered_at) IS NOT NULL;
