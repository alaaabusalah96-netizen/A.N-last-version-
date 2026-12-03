-- 129: FORCE ROW LEVEL SECURITY on company_group_members.
-- Migration 085 created the table with RLS enabled but not forced, and migration 114 forced the seven
-- sensitive tables without including this one. Today the application connects as an_app (not the owner,
-- not BYPASSRLS) so the policies already apply; FORCE closes the gap if anything ever runs as the owner.
-- Additive and reversible: ALTER TABLE ... NO FORCE ROW LEVEL SECURITY undoes it. No policy, column or data change.
ALTER TABLE company_group_members FORCE ROW LEVEL SECURITY;
