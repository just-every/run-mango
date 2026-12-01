ALTER TABLE campaign_revisions ADD COLUMN subject_test_json TEXT;
ALTER TABLE campaign_revisions ADD COLUMN subject_test_ends_at INTEGER;
ALTER TABLE recipient_steps ADD COLUMN subject_test_variant INTEGER CHECK (subject_test_variant BETWEEN 0 AND 7);
ALTER TABLE step_dispatches ADD COLUMN subject_test_result_json TEXT;
