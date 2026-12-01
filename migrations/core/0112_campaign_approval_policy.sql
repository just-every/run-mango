-- Existing user-authored revisions already carry attribution in their save and
-- creation history. Leave an unproven editor unknown until the next draft save.
-- A single assignment to the new column also lets Base replay it after restore.
ALTER TABLE campaign_revisions ADD COLUMN last_editor_operator_id TEXT;

UPDATE campaign_revisions SET last_editor_operator_id = CASE WHEN state = 'draft' THEN COALESCE(
  (SELECT a.actor_id FROM lifecycle_audit_entries a
    WHERE a.entity_type = 'campaign-revision' AND a.entity_id = campaign_revisions.id
      AND a.actor_type = 'operator'
      AND a.action IN ('draft.saved', 'audience.dormancy-changed', 'reusable-block.draft-created')
      AND a.occurred_at = campaign_revisions.updated_at
    ORDER BY a.occurred_at DESC, a.id DESC LIMIT 1),
  (SELECT t.actor_id FROM campaign_state_transitions t
    WHERE t.campaign_id = campaign_revisions.campaign_id AND t.actor_type = 'operator'
      AND t.reason IN ('draft-created', 'scheduled-edit-created', 'proposal-adopted')
      AND t.occurred_at = campaign_revisions.created_at
      AND campaign_revisions.created_at = campaign_revisions.updated_at
    ORDER BY t.id DESC LIMIT 1),
  (SELECT t.actor_id FROM campaigns c JOIN proposal_transitions t ON t.proposal_id = c.proposal_id
    WHERE c.id = campaign_revisions.campaign_id AND t.reason = 'grounded-generation'
      AND t.occurred_at = campaign_revisions.created_at AND t.actor_id <> 'system:proposal-generation'
      AND campaign_revisions.created_at = campaign_revisions.updated_at
    ORDER BY t.id DESC LIMIT 1)
) END;

CREATE TABLE campaign_approval_policy (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  updated_at INTEGER NOT NULL,
  operator_id TEXT NOT NULL
);

CREATE TABLE campaign_approval_notices (
  request_id TEXT NOT NULL REFERENCES lifecycle_audit_entries(id),
  operator_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  retry_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (request_id, operator_id)
);
CREATE INDEX campaign_approval_notices_pending ON campaign_approval_notices(status, retry_at);
CREATE INDEX campaign_approval_notices_operator ON campaign_approval_notices(operator_id);
