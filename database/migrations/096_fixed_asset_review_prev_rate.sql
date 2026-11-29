-- ==============================================================================
-- Migration 096: Fixed assets, keep the previous declining rate and rate basis in each review (additive)
-- fixed_asset_reviews already keeps the previous life, residual value and method. This adds the previous rate and its basis.
-- Existing rows stay NULL (the log is append-only); their previous values are derived from the chain of reviews in listHistory.
-- Rollback: ALTER TABLE fixed_asset_reviews DROP COLUMN prev_declining_rate, DROP COLUMN prev_rate_basis; delete the 096 row from schema_migrations.
-- ==============================================================================
ALTER TABLE fixed_asset_reviews ADD COLUMN IF NOT EXISTS prev_declining_rate NUMERIC(7,4) NULL;
ALTER TABLE fixed_asset_reviews ADD COLUMN IF NOT EXISTS prev_rate_basis VARCHAR(20) NULL
  CHECK (prev_rate_basis IS NULL OR prev_rate_basis IN ('annual_effective', 'nominal_monthly'));
