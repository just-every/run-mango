CREATE TABLE signup_landing_pages (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  template TEXT NOT NULL CHECK (template IN ('lead-magnet','waitlist','giveaway','event','launch')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  privacy_url TEXT NOT NULL,
  image_sha256 TEXT NOT NULL,
  has_download INTEGER NOT NULL CHECK (has_download IN (0,1)),
  challenge_enabled INTEGER NOT NULL CHECK (challenge_enabled IN (0,1)),
  published_at INTEGER NOT NULL,
  unpublished_at INTEGER
);

CREATE TABLE signup_landing_captures (
  consent_id TEXT PRIMARY KEY NOT NULL REFERENCES consent_evidence(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES signup_landing_pages(id)
);
