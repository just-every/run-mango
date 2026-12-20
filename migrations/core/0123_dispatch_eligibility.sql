-- NULL means no recorded email decision, including work predating this migration.
ALTER TABLE recipient_steps ADD COLUMN dispatch_eligibility TEXT
  CHECK (dispatch_eligibility IN ('eligible', 'permission', 'membership', 'other'));
