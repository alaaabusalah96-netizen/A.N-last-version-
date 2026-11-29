## Estimate history of a fixed asset (migration 096, additive)
- Each review now also keeps the previous declining rate and rate basis (two nullable columns; rollback in the migration header and runbook). Old rows are not touched: their previous values are derived from the chain of reviews.
- New endpoint GET /api/fixed-assets/:id/history and a table on the fixed assets screen under the review form: the original estimate first, then every review with reason, source (review or impairment), who and when, and the estimate before and after (life, residual value, method, rate, basis). The history can be rebuilt from the original estimate plus the reviews (tested against the real depreciation preview).
- Part replacement form: an asset with an impairment loss is no longer offered in the asset list (the server still refuses it with a reason).

## Replacement of a part of an asset after depreciation started (migration 095, additive)
- New table fixed_asset_part_replacements (append-only, tenant RLS). Rollback is in the migration header and the migrations runbook.
- Fixed assets screen: replace a part of an active asset. The user states the old part's original cost and where that figure comes from, the share of accumulated depreciation (proportional to cost unless entered), any sale proceeds, the loss or gain account, and the new part (own class, life, method). One journal entry derecognises the old part; the loss or gain goes to the account the user picks. The new part is a separate asset linked to the asset.
- Depreciation continues from the reduced cost and accumulated depreciation, prospectively; assets with no replacement are unchanged (tested). Assets with impairment or a recorded review are refused with a reason.

## One inventory account, sales field guard, stock document error alert (no migration)
- One place (inventoryAccountResolver) decides which account holds stock value: the published goods-receipt mapping, otherwise company settings. Manual receipts, issues, adjustments, sales cost of goods, sales returns and valuation now agree with goods receipts.
- Sales invoice API refuses fields it does not use (taxAmount, totalAmount...) with a clear Arabic message instead of ignoring them.
- Core mapping card (Main defect 2): a user who owns the mapping but cannot read the full company settings got blank fields ("not set") and Save would have cleared the saved mapping. The card now reads a mapping-only endpoint (GET /settings/mapping, accounting.mapping.write) and Save stays off until the values were read.
- Journal entry details: the reversed cell names the reversing entry number, and the reversing entry says which entry it reverses (two-way link, from the loaded list).
- AP aging report (Main decision, option 1): goods received and not yet invoiced (clearing account, GRNI) is its own line "بضاعة مستلمة ولم تُفوتر بعد" with the account code; it is not added to the invoiced payables total. No journal or schema change. EAS text on this classification is NOT VERIFIED (IFRS: liability recognised on receipt).
- Cost of goods picker (tester finding): stock adjustment/count and general-expense accounts are hidden from the COGS choice (name-based convenience filter, no account sub-type exists yet; the server does not enforce it). The goods-receipt mapping form already uses the inventory filter in the repo since 14b4097; the tester's screenshot shows an older deployed build (NOT VERIFIED on a new build).
- Goods-receipt mapping form (tester finding, still open on db96eab): the inventory dropdown used the catalog rule object, which skipped the cash/bank/customer exclusions; it now merges the default rule of the same field. The server also refuses publishing a goods-receipt mapping whose inventory account is cash/bank or reserved for another role (same check as company settings).
- Config mapping follow-up (tester): the refusal message no longer starts with the raw field path, and a goods-receipt mapping draft with a non-stock inventory account is refused at save, so a refused publish leaves no invalid draft.
- Stock document form: error message is announced (role=alert) and scrolled into view. Core mapping card shows a saved account that is no longer allowed with a warning, never as "not set".

## Stock account guard (no migration)
- Defect from the ERP tester (company TSA-RBAC01): a manual stock receipt posted DR 1100 Cash / CR 5100 expenses because the company's inventory account setting pointed at the cash account. Saving the inventory account now rejects cash/bank accounts (by name, by code 1100, or when a cash box or bank account is linked) and accounts used for another role. Every stock posting re-checks both sides, so an old wrong setting refuses the receipt instead of posting to cash. Old wrong entries are reversed by a reversing entry, never deleted.

## C2 comparative statements (no migration)
- Income statement and balance sheet can be shown with a prior period side by side (current, prior, change per account). Prior defaults to the same number of whole calendar months before, or the same number of days before, or one year earlier for the balance sheet; the user can enter the prior dates. Figures come from the same report functions as the single-period statements. Notes (C3) not included.

## Fixed assets hardening (no migration)
- Impairment: for an asset that has started depreciating, depreciation must be posted through the month of the test date before a loss is booked (carrying amount to the test date, IAS 36).
- Disposal: a gain can post only to a revenue/gain account and a loss only to an expense/loss account.
- Test fix: verifyCostCenterIssue1 CC-8 takes "today" from the database (the report compares created_at in the database time zone; the test used UTC and failed between 00:00 and 02:00 Cairo).

## C1 (migration 094)
- Income statement: the company classifies income and expense accounts into operating, investing, financing and income taxes from the screen (IFRS 18 categories, read on ifrs.org; Egypt adoption not verified). The statement shows operating profit, profit before financing and income taxes, financing, taxes and how many accounts are unclassified. No defaults, no change to any posted amount. Discontinued operations not built.

## C4a-4 (migration 093)
- Fixed assets: impairment loss. The user enters the recoverable amount and basis, the loss posts to profit or loss, depreciation continues on the revised carrying amount over a new remaining life. Append-only log. Reversal not built.

## C4a-3 (migration 092)
- Fixed assets: significant parts (components). A part is split out of an asset before the asset's first depreciation, keeps its own class, life and method, and is depreciated separately. Append-only split log, reclassification journal when the classes use different accounts, parent with live components cannot be disposed first.

## E2E in CI
- Browser smoke test now runs in CI after a test-only login user is seeded (script refuses to run outside NODE_ENV=test). Test updated to exact button names because the sidebar gained "مجموعة الشركات".

## C4a-2b (migration 091)
- Fixed assets: disposal, sale and scrapping with gain or loss journal, append-only disposal log, screen section and tests.

## C4a-2a (migration 090)
- Fixed assets: rate basis for declining balance, review log with prospective changes, plain Arabic messages, technical-text scan test.

# CHANGELOG

Source of truth for each entry: `git log` of https://github.com/alaaabusalah96-netizen/A.N-last-version- (main). Times are Cairo time (EET), 2026-11-28 unless noted.
This file starts at 2026-11-27 23:33. Earlier history is in `docs/foundation/AI_PROJECT_STATE.md` and the per-task `AN-*_RESULTS.md` files.

## Unreleased (pushed to main, not deployed or published)

- `f09400e` Batched dataset loader for the standards engine; documentation: CHANGELOG, `docs/ops/MIGRATIONS_RUNBOOK.md`, `docs/foundation/STANDARDS_ENGINE.md`, `DESIGN_DECISIONS.md`, `KNOWN_BLOCKED.md`, dataset v3 and its change note, update of `AI_PROJECT_STATE.md`.
- `4e22f18` GET `/api/standards/policies` accepts `limit` and `offset` (max 200) and returns `total` when paged. StandardsPanel loads the policy catalog 20 rows at a time (button "عرض المزيد") and, after a profile save, reloads only the profile. No API call over 1 s when opening the screen with 20 rows (measured with the local build against the live DB).

- Next push (C4a, migration 089): fixed assets and depreciation. Tables fixed_asset_classes, fixed_assets, fixed_asset_depr_runs, fixed_asset_depr_lines (RLS forced). No life, rate or salvage is seeded: the company enters every value. Straight-line and declining-balance, three start conventions (IAS 16 para 55), one posted run per month, no gaps, one aggregated journal per run. Permissions assets:read/write/depreciate, screen "الأصول الثابتة". Also: the standards screen updates from the PUT response (save 3.6 s to 1.95 s on live). Units of production is NOT IMPLEMENTED and is rejected. Details in `docs/foundation/FIXED_ASSETS.md`.

- Earlier push (M0, migration 088): journal entries record the accounting framework in force on the entry date (journal_entries.framework_code, country_code, profile_id; old rows stay NULL). New table company_policy_elections (company choice where a standard allows more than one treatment; append-only). Endpoints GET/PUT `/api/standards/elections`. Settings screen section and journal detail field. No amount, account or status of any journal changes. Rollback is in the migration header.

- 15:14 `3d2216e` Accounting standards engine, steps A and B. Migration 087. Frameworks, per-company framework and country with history, append-only policy catalog with valid_from and valid_to, dataset loader, `/api/standards/*`, StandardsPanel on the company settings screen. No posting path reads it yet. See `docs/foundation/STANDARDS_ENGINE.md`.
- 14:05 `c3ec22b` Fewer queries on stock issue and group ship (measured live: ship 70.1 s to 11.2 s, 467 to 61 queries; stock issue document 68 s to 9.7 s).
- 12:59 `947c5bc` Intercompany stock transfers inside one group (migration 086).
- 12:09 `d566381` Company groups (migration 085).
- 11:20 `2858684` Optional expiry date on stock receipts (migration 084).
- 10:25 `385d2b4` Cost center on stock issues (migration 083).
- 09:29 `b738d14` Physical stocktake (migration 082).
- 08:51 `6cfb1c8`, 07:55 `12106d8`, 06:13 `2dcae52`, 23:33 (Nov 27) `90b8493` Performance work: batch DB operations, bulk GRN processing, cache lookups.
- 05:26 to 04:08 `0846e20`, `bd83aec`, `ffc0452`, `05e2812`, `f785045` Fleet record editing, sales query optimisation, sales returns panel.
- 03:38 `1872adc` Multi-line fleet expenses (migration 081).
- 02:51 to 00:09 `d605ddc`, `52d0250`, `c3e2013`, `5df295f`, `440dddf`, `4ff982b`, `6f53dd9` Multi-invoice supplier payments (migration 080) and sales collections (migration 079), payment and collection line components.
- 23:51 (Nov 27) `f4f4862` Voucher line counts exposed (migration 078).

Not every commit above was described line by line; see `git show <sha>` for the exact change. Entries listed here are taken from the commit subjects.
