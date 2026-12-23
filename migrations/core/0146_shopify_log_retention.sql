-- Removing one shopper's browsing leaves nothing missing about anyone else, and rows cleared after
-- 30 days were already read. Neither may move the start of what audiences can rely on. That start
-- is coverage_start, or evidence_start once rows had to be cleared before Mango had read them.
-- No row is rewritten: NULL means the channel's history is complete since coverage_start.
ALTER TABLE commerce_channels ADD COLUMN evidence_start INTEGER;
DROP TRIGGER commerce_observation_erased;
-- A reader paging the log begins again after a withdrawal or erasure, not after routine clearing.
CREATE TRIGGER commerce_observation_erased AFTER DELETE ON commerce_observations
WHEN OLD.received_at>=(SELECT retention_start FROM commerce_channels WHERE id=OLD.channel)
BEGIN
  UPDATE commerce_channels SET log_revision=log_revision+1 WHERE id=OLD.channel;
END;
