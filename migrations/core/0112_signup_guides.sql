CREATE TABLE signup_guides (
  id TEXT PRIMARY KEY NOT NULL,
  filename TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX signup_guides_active_idx ON signup_guides(active) WHERE active = 1;

-- Keep guide authority outside the audience CSV ledger. Native account backups
-- carry these tables and the private R2 objects together.
CREATE TABLE signup_guide_requests (
  consent_evidence_id TEXT PRIMARY KEY NOT NULL REFERENCES consent_evidence(id) ON DELETE CASCADE,
  guide_id TEXT NOT NULL REFERENCES signup_guides(id)
);

CREATE TABLE signup_guide_entitlements (
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  guide_id TEXT NOT NULL REFERENCES signup_guides(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (contact_id, guide_id)
);
