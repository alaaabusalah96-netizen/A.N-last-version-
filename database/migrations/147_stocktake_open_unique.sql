-- 147: replace the company-wide stocktake advisory lock (additive)
-- 1. One open stocktake per (company, warehouse) is enforced by the database.
-- 2. Stocktake numbers come from the atomic counter instead of MAX()+1.
CREATE UNIQUE INDEX IF NOT EXISTS uq_inv_stocktakes_open_warehouse
  ON inv_stocktakes(company_id, warehouse_id)
  WHERE status = 'counting';

INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT s.company_id, 'stocktake', 'STK', MAX(s.stocktake_no) + 1, now()
FROM inv_stocktakes s
GROUP BY s.company_id
ON CONFLICT (company_id, doc_type) DO NOTHING;
