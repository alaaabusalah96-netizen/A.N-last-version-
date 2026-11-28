# Design decisions and reasons

Each entry: decision, reason, source. Sources are the project owner's instructions relayed on the dates shown, or the code and migration headers. Dates are 2026-11-27/28.

1. Counts never post a journal. Reason: owner principle (a count is information, not a financial event).
2. A shortage is owed by the employee. Reason: owner principle; custody shortage settlements exist in migration 062.
3. Treatments are configurable; each rule cites a standard or is configurable. Reason: owner principle (legally and financially sound).
4. Custody follows company units and per-role permissions (migration 071, 075). Reason: owner instruction.
5. Between companies of one group, stock moves at cost; finished product at the market selling price. Reason: owner pricing instruction. Implemented so far: price basis `cost` only; `market` is stored as reserved and not posted (migration 086 header).
6. Intercompany transfer is two legs, one transaction per company, so "shipped and not yet received" is a real in-transit state (migration 086 header). Reason: each company keeps its own books under tenant RLS.
7. Company groups are platform-level catalog tables; a company belongs to at most one group; tenant RLS on company data is unchanged (migration 085 header).
8. Standards are data, not code: frameworks, per-company profile with history, append-only policy versions with valid_from and valid_to. Reason: owner order of 2026-11-28 15:49 (updatable engine by case, country and effective date). The idea came from the old repository's `src/an-core/standards/`; no code was copied.
9. ACTIVE only for rows with an OPENED official source and an exact effective date; everything else DRAFT and visible with its status. Reason: owner rule: never invent standards, dates or rates.
10. No tax rates seeded. Reason: the rates 22.5% and 14% were not verified; the corporate tax rate in the source shows 20%.
11. Legal in-force date is a separate labelled field, never the standard's application date. Reason: owner decision at 16:58 on 2026-11-28 for EAS 10, 23, 35, 36.
12. Speed work targets query count, not CPU: the live database costs about 144 ms per query, so batching queries is the lever (commit `c3ec22b`: 467 to 61 queries on a group ship).
13. Fixes are made in Google AI Studio and pushed from its GitHub panel; the repository and the AI Studio project must stay identical; nothing is deployed or published by the engineering track. Reason: owner workflow rule.
14. Live migrations: additive only, after CI green, with a rollback line. Reason: owner standing approval of 2026-11-27 12:07 for the live database the app is connected to.
15. A pass requires the full battery and full unit tests before a push; BLOCKED or FAIL is never reported as PASS.
