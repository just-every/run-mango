CREATE TABLE subscriber_referral_links (
  contact_id TEXT PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE subscriber_referrals (
  evidence_id TEXT PRIMARY KEY REFERENCES consent_evidence(id) ON DELETE CASCADE,
  referrer_id TEXT NOT NULL REFERENCES subscriber_referral_links(contact_id) ON DELETE CASCADE,
  referred_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  confirmed_at INTEGER,
  CHECK (referrer_id <> referred_id)
);
CREATE UNIQUE INDEX subscriber_referrals_confirmed_reader ON subscriber_referrals(referred_id) WHERE confirmed_at IS NOT NULL;
CREATE INDEX subscriber_referrals_referrer ON subscriber_referrals(referrer_id, confirmed_at);
CREATE INDEX subscriber_referrals_referred ON subscriber_referrals(referred_id);

CREATE TABLE subscriber_referral_milestones (
  id TEXT PRIMARY KEY,
  threshold INTEGER NOT NULL UNIQUE CHECK (threshold > 0),
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('code','file','manual')),
  reward TEXT NOT NULL,
  file_type TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK ((kind = 'file') = (file_type IS NOT NULL))
);

CREATE TABLE subscriber_referral_awards (
  id TEXT PRIMARY KEY,
  milestone_id TEXT NOT NULL REFERENCES subscriber_referral_milestones(id),
  referrer_id TEXT NOT NULL REFERENCES subscriber_referral_links(contact_id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','sending','sent','failed','uncertain','withheld')),
  awarded_at INTEGER NOT NULL,
  available_at INTEGER NOT NULL DEFAULT 0,
  attempted_at INTEGER,
  fulfilled_at INTEGER,
  fulfilled_by TEXT,
  UNIQUE (referrer_id, milestone_id)
);
CREATE INDEX subscriber_referral_awards_delivery ON subscriber_referral_awards(state, awarded_at);

-- This runs inside the same D1 transaction as the successful one-time confirmation.
CREATE TRIGGER subscriber_referral_confirmation AFTER UPDATE OF confirmed_at ON consent_confirmations
WHEN OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL AND NEW.channel = 'email'
BEGIN
  UPDATE subscriber_referrals SET confirmed_at = NEW.confirmed_at
    WHERE evidence_id = NEW.consent_evidence_id AND referred_id = NEW.contact_id AND confirmed_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM subscriber_referrals prior WHERE prior.referred_id = NEW.contact_id AND prior.confirmed_at IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM consent_evidence prior WHERE prior.contact_id = NEW.contact_id AND prior.channel = 'email'
          AND prior.confirmed_at IS NOT NULL AND prior.id <> NEW.consent_evidence_id
      );
  INSERT INTO subscriber_referral_awards (id, milestone_id, referrer_id, awarded_at)
    SELECT lower(hex(randomblob(16))), m.id, r.referrer_id, NEW.confirmed_at
    FROM subscriber_referrals r CROSS JOIN subscriber_referral_milestones m
    WHERE r.evidence_id = NEW.consent_evidence_id AND r.confirmed_at = NEW.confirmed_at
      AND m.threshold <= (SELECT COUNT(*) FROM subscriber_referrals credited
        WHERE credited.referrer_id = r.referrer_id AND credited.confirmed_at IS NOT NULL)
    ON CONFLICT(referrer_id, milestone_id) DO NOTHING;
END;

-- Delivery outcomes remain in Activity if a reader's referral records are erased.
CREATE TRIGGER subscriber_referral_award_outcome AFTER UPDATE OF state ON subscriber_referral_awards
WHEN OLD.state <> NEW.state AND NEW.state IN ('sent','failed','uncertain','withheld')
BEGIN
  INSERT INTO lifecycle_audit_entries (id, operation_key, entity_type, entity_id, action, actor_type, actor_id, detail_json, occurred_at, created_at)
    VALUES (lower(hex(randomblob(16))), 'referral-reward:' || NEW.id || ':' || NEW.state, 'referral-award', NEW.id,
      'referral.reward-' || NEW.state, 'system', 'subscriber-referrals', '{}',
      CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER))
    ON CONFLICT(operation_key) DO NOTHING;
END;
