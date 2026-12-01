-- Pending attribution is attached only to locally captured consent.
CREATE TABLE newsletter_partner_signups (
 evidence_id TEXT PRIMARY KEY REFERENCES consent_evidence(id) ON DELETE CASCADE,
 partner_id TEXT NOT NULL REFERENCES newsletter_partners(id)
);
CREATE TRIGGER newsletter_partner_signup_confirmed AFTER UPDATE OF confirmed_at ON consent_confirmations
WHEN OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL BEGIN
 DELETE FROM newsletter_partner_signups WHERE evidence_id=NEW.consent_evidence_id;
END;

-- Keep only anonymous daily totals after confirmation, including after contact erasure.
CREATE TABLE newsletter_partner_growth (
 partner_id TEXT NOT NULL REFERENCES newsletter_partners(id),
 day TEXT NOT NULL,
 confirmed INTEGER NOT NULL CHECK(confirmed>0),
 PRIMARY KEY(partner_id,day)
);
