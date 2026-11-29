# Migrations runbook (apply and roll back)

Facts below come from `scripts/migrate.ts`, the migration files in `database/migrations/` and the live runs on 2026-11-28 (086 and 087).

## Rules in force
- Additive only on a live database: new tables, new nullable columns. No drops or renames of existing objects.
- Apply only after CI is green on the pushed commit.
- Every new migration from 078 to 087 carries a `Rollback:` line in its header. Older migrations do not (11 of 87 files contain the word "rollback"; the check was `grep -il rollback database/migrations/*.sql`).
- Test data created on a live test database is voided, not deleted.

## Apply
1. Get the owner connection string from the secret store. Never print it, log it or put it in a file in the repo.
2. From the repo root:
   `env -u DATABASE_URL DATABASE_SSL_CA_FILE=<ca file> MIGRATION_DATABASE_URL="<owner url>" NODE_ENV=test npx tsx scripts/migrate.ts`
3. Expected output: `[SKIP] ... (already applied)` for old files, `[APPLYING]` then `[SUCCESS]` for the new one, then `Migration completed successfully. Executed: N new migration(s).`
4. Delete any temporary file that held the connection string.

## Verify after applying
- Trial balance and journal counts before and after (the new tables must not change them).
- The new screen or endpoint with a real login.

## Roll back (per migration, copy from the file header)
- 089: `DROP TABLE fixed_asset_depr_lines, fixed_asset_depr_runs, fixed_assets, fixed_asset_classes;` (then delete its row from `schema_migrations`). Reverse any posted depreciation journals first.
- 090: `DROP TABLE fixed_asset_reviews; DROP FUNCTION fixed_asset_reviews_guard(); ALTER TABLE fixed_assets DROP COLUMN rate_basis;` (then delete its row from `schema_migrations`). The review log is append-only; dropping it loses the history of life, residual value and method reviews.
- 091: `DROP TABLE fixed_asset_disposals; DROP FUNCTION fixed_asset_disposals_guard();` then restore `fixed_assets_status_check` without 'disposed' (only when no asset is disposed), delete its row from `schema_migrations`. Reverse the disposal journals first (a disposal is reversed by a reversing journal entry, the row is never deleted).
- 092: only while the components have no posted depreciation: restore each parent cost to `parent_cost_before`, reverse the reclassification journals, delete the component asset rows, then `DROP TABLE fixed_asset_components; DROP FUNCTION fixed_asset_components_guard(); ALTER TABLE fixed_assets DROP COLUMN parent_asset_id;` and delete its row from `schema_migrations`.
- 093: `DROP TABLE fixed_asset_impairments; DROP FUNCTION fixed_asset_impairments_guard();` and delete its row from `schema_migrations`. Reverse each impairment journal first. The review row created with each impairment is append-only: reverse its effect by a later review with the previous life, or remove it in a maintenance window before any depreciation uses it.
- 095: only while no depreciation was posted after a replacement: reverse each replacement journal, restore the asset cost (cost + cost_removed), delete the new part asset row, then `DROP TABLE fixed_asset_part_replacements; DROP FUNCTION fixed_asset_part_replacements_guard();` and delete its row from `schema_migrations`.
- 096: `ALTER TABLE fixed_asset_reviews DROP COLUMN prev_declining_rate, DROP COLUMN prev_rate_basis;` and delete its row from `schema_migrations`. Nothing else reads these columns except the estimate history view, which then derives previous values from the review chain.
- 094: `DROP TABLE account_pl_categories;` and delete its row from `schema_migrations`. No journal data is touched; income statement categories fall back to operating.
- 087: `DROP TABLE accounting_policies, company_accounting_profiles, accounting_frameworks; DROP FUNCTION accounting_append_only_guard();` then delete the 087 row from `schema_migrations`.
- 086: `DROP TABLE group_transfer_lines, group_transfers, company_intercompany_accounts;` (then delete its row from `schema_migrations`).
- 085: `DROP TABLE company_group_users, company_group_members, company_groups;` (then delete its row from `schema_migrations`).
- 078 to 083: see the `Rollback:` line in each file header.
- 084: `ALTER TABLE inv_stock_movements DROP COLUMN expiry_date;` then delete the 084 row from `schema_migrations`.
Rolling back drops the data in those tables. Take a backup first (`docs/ops/BACKUP.md`).

## First run on a clean database
See `docs/ops/FIRST_RUN.md`.
