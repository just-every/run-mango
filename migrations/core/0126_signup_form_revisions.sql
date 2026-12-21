-- Private drafts never appear in signup_landing_pages. A publication points
-- at that native page by (form_id, published_at). Removal keeps both histories.
CREATE TABLE signup_form_revisions (
  id TEXT PRIMARY KEY NOT NULL,
  form_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  slug TEXT NOT NULL,
  page_json TEXT NOT NULL,
  image_base64 TEXT,
  business TEXT NOT NULL,
  sponsor_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  operation_id TEXT NOT NULL UNIQUE,
  saved_at INTEGER NOT NULL,
  published_at INTEGER,
  decision_id TEXT UNIQUE,
  UNIQUE(form_id, version),
  UNIQUE(form_id, published_at)
);
CREATE UNIQUE INDEX signup_form_slug ON signup_form_revisions(slug) WHERE version=1;
CREATE INDEX signup_landing_by_page ON signup_landing_captures(page_id);
