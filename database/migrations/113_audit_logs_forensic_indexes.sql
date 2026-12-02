-- ==============================================================================
-- Migration 113: forensic indexes on audit_logs (additive, index-only)
-- audit_logs is append-only and grows ~14k rows/day (56,639 rows / 25 MB on 2026-12-02).
-- Measured with EXPLAIN ANALYZE before this change: a time-range query was a Seq Scan over
-- 56,639 rows / 2,497 shared buffers, and an entity-history query was Seq Scan + Sort.
-- Only pkey, actor_user_id, action and company_id were indexed; the two access paths a
-- forensic review actually uses (by time window, and by document history) had no index.
-- No table, column or data change. Rollback: DROP INDEX audit_logs_created_at_idx;
-- DROP INDEX audit_logs_entity_history_idx;
-- then delete the 113 row from schema_migrations.
-- Plain CREATE INDEX (not CONCURRENTLY): the migration runner wraps each file in a
-- transaction, and CONCURRENTLY cannot run inside one. At this table size the build is
-- sub-second, so the write lock on audit_logs is shorter than one request round trip.
-- ==============================================================================
CREATE INDEX IF NOT EXISTS audit_logs_created_at_idx
  ON audit_logs (created_at);

CREATE INDEX IF NOT EXISTS audit_logs_entity_history_idx
  ON audit_logs (entity_type, entity_id, created_at DESC);
