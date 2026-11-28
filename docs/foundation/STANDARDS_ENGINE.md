# Accounting standards engine (steps A and B)

Status: IMPLEMENTED, pushed in `3d2216e`, migration 087 applied on the live test database on 2026-11-28 (17:22 Cairo), CI green on that commit.
The engine is decision data only. No journal, posting or report reads it yet.

## What exists
- Tables (migration 087): `accounting_frameworks` (IFRS, IFRS_SME, EAS, TAX), `company_accounting_profiles` (per company: framework + country + valid_from, append-only, tenant RLS forced), `accounting_policies` (platform catalog, append-only, valid_from/valid_to, status DRAFT/ACTIVE/SUPERSEDED/RETIRED).
- Service: `src/server/standards/standardsService.ts`. Routes: `src/server/routes/standardsRoutes.ts` under `/api/standards` (frameworks, profile GET/PUT, policies GET/POST, resolve, dataset POST).
- Permissions: setting a company profile needs company-settings write permission. Creating a policy and loading a dataset need platform admin. Reading frameworks and policies is allowed to any signed-in user.
- Screen: `src/components/companies/StandardsPanel.tsx`, shown under the company settings card (menu: إعدادات الشركة).
- Tests: `scripts/verifyStandards1.ts` (service and database), `scripts/verifyStandardsUi1.ts` (static wiring only, not a screen test).

## Rules
- A policy can be ACTIVE only with a verified source, a source reference and a valid_from date. A DRAFT never resolves.
- Rows are never deleted. The only allowed update on a policy is closing a version (valid_to, status). A same-date verified correction supersedes the old version.
- No rule, date or tax rate is invented. The seed has no policies and no tax rates.

## Dataset loader
- Input: rows in the native dataset shape (see `standards_dataset_v3.json`), a dataset version label and a note. The call is recorded in the audit log.
- A row becomes ACTIVE only if `verification_status` is `OPENED`, `source_url` is an http(s) URL and `effective_from` is an exact `YYYY-MM-DD` date (optionally followed by "(day after publication)"). Everything else is stored as DRAFT, with the source, the raw date text and the verification status kept in `value` and shown on the screen.
- Policy key is `standard.<slug of the id>` (example: `standard.eas_10`).
- Loading identical rows again changes nothing (reported as `unchanged`).
- The load is batched: one read of the frameworks, one read of the latest stored version of every key, one multi-row insert for new keys. Keys that already exist and changed go through `createPolicyVersion` one by one. Duplicate ids inside one file and unknown frameworks are rejected per row. The first version of the loader (one transaction per row, about 8 queries per row) took 76 s for 74 rows on the live test database.
- Optional row fields `legal_in_force_date` and `legal_in_force_source` are kept in `value` as `legalInForceDate` and `legalInForceSource`. They are shown on the screen with the label "تاريخ النفاذ القانوني (ليس تاريخ تطبيق المعيار)". They never set `valid_from`.

## Dataset v3 (loaded live on 2026-11-28)
- File: `docs/foundation/standards/standards_dataset_v3.json` (74 rows). Change note v2 to v3: `docs/foundation/standards/standards_changes_v2_to_v3.md`.
- Origin: research dataset supplied by the project owner's research track. Each row carries its own official source URL and verification status; this repo does not re-verify them.
- Status mix in the file: 62 OPENED, 11 OFFICIAL_URL_EXCERPT_ONLY, 1 secondary source (counts as reported with the dataset).
- Load result on the live test database: 23 ACTIVE, 51 DRAFT, 0 rejected. A second load: 74 unchanged.
- The 9 OPENED rows with conditional dates stay DRAFT until reviewed: EG-DEC-3287-2023, EG-DEC-3527-2024, EAS 13, EAS 34, EAS 51, EG-TAX-ITL-7-2024, EG-TAX-VAT-67-2016, EAS 38, EAS 17.
- EAS 10, 23, 35, 36: the file has no application date. The in-force date of Decree 883/2023 (2023-03-07) is added in the file as `legal_in_force_date` and is labelled as a legal in-force date only. This addition was made by the engineering track on the project owner's instruction; it is not in the original research file.
- Corporate tax rate: not verified (the original Law 91/2005 text shows 20%). No rate is seeded; the rate stays unverified and configurable.

## Updating the dataset
Post the new rows with a new `datasetVersion` and a note to `POST /api/standards/dataset` as platform admin. Changed rows become new versions (the old version is closed). Nothing is overwritten.

## Not done yet
Design steps C1 to C6 (finance costs and income tax split, comparatives, notes, fixed assets with revaluation and OCI, leases IFRS 16, deferred tax IAS 12), and any use of a policy by posting or reports.

## Policy catalog paging

`GET /api/standards/policies?limit=N&offset=M` returns a page (limit max 200) plus `total`. Without `limit` the full list is returned as before. The screen asks for 20 rows per page. Reason: loading all 74 rows on the live DB took 3.8 s on screen open.

## M0: framework recorded on journals, company elections (migration 088)

- `journal_entries.framework_code`, `country_code`, `profile_id`: set when a draft is created, from the company profile in force on the entry date (one lateral lookup inside the INSERT). Entries created before 088 stay NULL. A later profile change never rewrites an entry. Source: `src/server/accounting/journalRepository.ts` (`createDraft`).
- `company_policy_elections`: the company's choice where a standard allows more than one treatment, by `valid_from`, append-only with RLS. Allowed keys and values live in `ELECTION_KEYS` in `standardsService.ts`: `ppe.measurement_model` (IAS 16: cost, revaluation), `ppe.depreciation_method` (IAS 16: straight_line, declining_balance, units_of_production), `inventory.cost_formula` (IAS 2: weighted_average, fifo; LIFO is not allowed). `resolveElection` returns `NOT_ELECTED` when nothing was chosen, and callers then keep the current behaviour.
- Nothing posts differently yet. Later phases (fixed assets, reports by framework) read these elections.
- Rollback: see the header of `database/migrations/088_standards_applied_to_journals.sql`.
