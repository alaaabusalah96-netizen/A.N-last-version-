-- 150: outbox worker needs (additive)
-- 1. DELETE for the retention sweep: processed and dead events are purged, pending ones never are.
-- 2. An index for that sweep so it never scans the whole table.
-- The claim path already has idx_outbox_events_claim (status, available_at) WHERE status = 'pending'.

GRANT DELETE ON outbox_events TO an_app;

CREATE INDEX IF NOT EXISTS idx_outbox_events_retention
  ON outbox_events(status, processed_at)
  WHERE status IN ('processed', 'dead');
