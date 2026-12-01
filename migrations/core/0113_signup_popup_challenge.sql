ALTER TABLE signup_settings ADD COLUMN popup_challenge_enabled INTEGER NOT NULL DEFAULT 1
  CHECK (popup_challenge_enabled IN (0, 1));
