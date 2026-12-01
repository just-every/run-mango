ALTER TABLE audience_segments ADD COLUMN membership_checked_at INTEGER;

-- Membership transitions live in the contact ledger and follow contact merges, erasure and backup.
CREATE INDEX contact_history_segment_membership ON contact_history(
  json_extract(CASE WHEN json_valid(detail) THEN detail END, '$.segmentId'), contact_id, occurred_at DESC, id DESC
) WHERE kind IN ('segment-joined', 'segment-left');
