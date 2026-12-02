-- Preserve the original entry identity and byte receipt. Only the native,
-- guarded contact-erasure transaction may redact personal data from its path.
DROP TRIGGER move_in_archive_entries_immutable_update;
CREATE TRIGGER move_in_archive_entries_immutable_update BEFORE UPDATE ON move_in_archive_entries
WHEN NEW.archive_id IS NOT OLD.archive_id OR NEW.ordinal IS NOT OLD.ordinal
  OR NEW.size IS NOT OLD.size OR NEW.compressed_size IS NOT OLD.compressed_size
  OR NEW.sha256 IS NOT OLD.sha256 OR NEW.part IS NOT OLD.part OR NEW.disposition IS NOT OLD.disposition
  OR NOT EXISTS (SELECT 1 FROM audience_erasure_guard WHERE value=1)
  OR NOT EXISTS (SELECT 1 FROM audience_erasures WHERE state='pending')
BEGIN SELECT RAISE(ABORT,'ARCHIVE_ENTRY_IMMUTABLE'); END;
