ALTER TABLE signup_settings ADD COLUMN popup_dismiss_days INTEGER
  CHECK (popup_dismiss_days BETWEEN 1 AND 365);
