ALTER TABLE newsletter_partners ADD COLUMN pairing_fingerprint TEXT;
ALTER TABLE newsletter_partners ADD COLUMN disconnected_at INTEGER;
CREATE UNIQUE INDEX newsletter_partner_pairing_fingerprint ON newsletter_partners(pairing_fingerprint);
