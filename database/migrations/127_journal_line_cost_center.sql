-- 127: cost-centre dimension on journal lines.
-- Until now a cost centre lived only on inv_stock_movements (083) and in the report, so the
-- accounting entry of an operational issue carried no cost centre at all (JE-000020 in QA-LIVE02).
-- Nullable on purpose: no default, no backfill. Only the paths that already carry a cost centre set it.
ALTER TABLE journal_lines ADD COLUMN IF NOT EXISTS cost_center_id UUID NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_journal_lines_cost_center') THEN
    ALTER TABLE journal_lines
      ADD CONSTRAINT fk_journal_lines_cost_center
      FOREIGN KEY (company_id, cost_center_id) REFERENCES org_units (company_id, id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_journal_lines_cost_center
  ON journal_lines (company_id, cost_center_id) WHERE cost_center_id IS NOT NULL;
