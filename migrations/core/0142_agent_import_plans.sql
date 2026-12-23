-- An import an agent prepares has tables of its own, so a release that knows only the owner's
-- reviewed plans never meets one. plan_json holds its counts and the owner's answers.
CREATE TABLE agent_import_plans (
 fingerprint TEXT PRIMARY KEY,
 principal_id TEXT NOT NULL,
 plan_json TEXT NOT NULL,
 source_digest TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX agent_import_plans_source_actor ON agent_import_plans(source_digest,principal_id);
-- The files wait here until the import starts.
CREATE TABLE agent_import_plan_chunks (
 fingerprint TEXT NOT NULL REFERENCES agent_import_plans(fingerprint) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL,
 content TEXT NOT NULL,
 PRIMARY KEY(fingerprint,ordinal)
);
-- Everyone the files name, so a person's deletion finds the plan.
CREATE TABLE agent_import_plan_contacts (
 fingerprint TEXT NOT NULL REFERENCES agent_import_plans(fingerprint) ON DELETE CASCADE,
 contact_id TEXT NOT NULL,
 email TEXT NOT NULL,
 PRIMARY KEY(fingerprint,contact_id,email)
);
CREATE INDEX agent_import_plan_contacts_contact ON agent_import_plan_contacts(contact_id);
CREATE INDEX agent_import_plan_contacts_email ON agent_import_plan_contacts(email);
-- As on the owner's plans (0034): nothing is written while a person's deletion is under way.
CREATE TRIGGER audience_erasure_agent_import_plans_insert BEFORE INSERT ON agent_import_plans WHEN EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending') AND NOT EXISTS(SELECT 1 FROM audience_erasure_guard WHERE value=1) BEGIN SELECT RAISE(ABORT,'CONTACT_ERASURE_PENDING'); END;
CREATE TRIGGER audience_erasure_agent_import_plans_update BEFORE UPDATE ON agent_import_plans WHEN EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending') AND NOT EXISTS(SELECT 1 FROM audience_erasure_guard WHERE value=1) BEGIN SELECT RAISE(ABORT,'CONTACT_ERASURE_PENDING'); END;
CREATE TRIGGER audience_erasure_agent_import_plan_chunks_insert BEFORE INSERT ON agent_import_plan_chunks WHEN EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending') AND NOT EXISTS(SELECT 1 FROM audience_erasure_guard WHERE value=1) BEGIN SELECT RAISE(ABORT,'CONTACT_ERASURE_PENDING'); END;
CREATE TRIGGER audience_erasure_agent_import_plan_chunks_update BEFORE UPDATE ON agent_import_plan_chunks WHEN EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending') AND NOT EXISTS(SELECT 1 FROM audience_erasure_guard WHERE value=1) BEGIN SELECT RAISE(ABORT,'CONTACT_ERASURE_PENDING'); END;
CREATE TRIGGER audience_erasure_agent_import_plan_contacts_insert BEFORE INSERT ON agent_import_plan_contacts WHEN EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending') AND NOT EXISTS(SELECT 1 FROM audience_erasure_guard WHERE value=1) BEGIN SELECT RAISE(ABORT,'CONTACT_ERASURE_PENDING'); END;
CREATE TRIGGER audience_erasure_agent_import_plan_contacts_update BEFORE UPDATE ON agent_import_plan_contacts WHEN EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending') AND NOT EXISTS(SELECT 1 FROM audience_erasure_guard WHERE value=1) BEGIN SELECT RAISE(ABORT,'CONTACT_ERASURE_PENDING'); END;
