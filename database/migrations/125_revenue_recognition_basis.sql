-- Migration 125: the basis on which revenue is recognised.
--
-- Why: revenue was recognised on the invoice date, and nothing recorded which basis the company
-- uses. This column makes the basis explicit and defaulted, so the posting code can refuse any
-- basis it does not implement instead of silently assuming one.
--
-- What this file does: one ADD COLUMN IF NOT EXISTS with a NOT NULL default. Existing rows take the
-- default. It is re-runnable. No UPDATE, no DELETE, no DROP, no ALTER COLUMN TYPE.
ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS revenue_recognition_basis TEXT NOT NULL DEFAULT 'DELIVERY_DATE';
