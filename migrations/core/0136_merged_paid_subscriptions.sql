-- Earlier contact merges left a paid plan on the deleted contact. Return each one
-- to the contact that exists now, following later merges of the same person.
UPDATE paid_subscriptions SET contact_id=coalesce((
  WITH RECURSIVE later(id,depth) AS (
    SELECT survivor_contact_id,1 FROM contact_merges WHERE merged_contact_id=paid_subscriptions.contact_id
    UNION ALL SELECT m.survivor_contact_id,l.depth+1 FROM contact_merges m JOIN later l ON m.merged_contact_id=l.id WHERE l.depth<100
  ) SELECT l.id FROM later l JOIN contacts c ON c.id=l.id LIMIT 1
),contact_id)
WHERE EXISTS (SELECT 1 FROM contact_merges WHERE merged_contact_id=paid_subscriptions.contact_id)
  AND NOT EXISTS (SELECT 1 FROM contacts WHERE id=paid_subscriptions.contact_id);
