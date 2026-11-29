# Fixed assets and depreciation (C4a)

Status: built and tested locally. Live status is in CHANGELOG.md.

## What it does
- Classes carry three GL accounts: asset (type asset), accumulated depreciation (asset or liability, contra), depreciation expense (type expense). All three must be active, postable and different.
- An asset has cost, salvage value, useful life in months, method, start convention, in-service date. Nothing is seeded or defaulted. The method may come from the company election `ppe.depreciation_method` (valid on the in-service date); with neither, the asset is refused.
- Depreciation run: one per company per month-end, posted in order (a missing earlier month blocks a later one), one balanced journal entry aggregated per class (Dr expense, Cr accumulated depreciation), idempotent by a unique constraint and an advisory lock. The whole run is one transaction: if the journal cannot post (for example no open period) nothing is left behind.
- An asset whose in-service date falls inside an already posted month is refused (no silent catch-up).

## Rules and sources
- IAS 16 para 50 and 53: depreciable amount = cost less residual value, allocated over the useful life.
- IAS 16 para 55: depreciation starts when the asset is available for use. Three start conventions are selectable: in-service month, following month, daily pro-rata for the first month. Which one applies is the company's decision (NOT decided here).
- IAS 16 para 62: straight-line and diminishing-balance are two named methods. Units of production is also named there and is NOT IMPLEMENTED (rejected with a message).
- Arithmetic is in integer cents. The last month of the life takes the remainder, so book value ends exactly at the salvage value. Declining balance is forced to exhaust at the life horizon.

## Not built (C4b and later)
Disposal and gain or loss, revaluation, impairment, transfer between group companies, component depreciation, units of production.

## Rollback
See MIGRATIONS_RUNBOOK.md, 089.

## C4a-2 (migration 090)
- Declining-balance rate basis is chosen per asset: annual effective (book value falls by exactly the rate over 12 months) or nominal monthly (rate / 12). Measured on 12000 at 20%: effective 2400.00 (20.00%), nominal 2191.78 (18.26%). Assets created before 090 keep nominal monthly.
- Review of useful life, residual value and method: effective from a month that has no posted depreciation, never changes past months, reason required, previous values kept in an append-only log (IAS 16 para 51, change in estimate per IAS 8 para 36-38). The EAS 10 text itself is NOT VERIFIED yet.
- Scan for technical text in user-visible strings: scripts/verifyUiNoTechText1.ts (strict for fixed assets, counts the rest).
- NOT DONE yet: disposal, sale, impairment, revaluation, components.

## C4a-2b (migration 091): disposal, sale and scrapping
- Source: IAS 16 para 67-72 (derecognition on disposal; gain or loss in profit or loss, not revenue; date of disposal is when control passes). Official text read at ifrs.org. The EAS 10 text is NOT VERIFIED.
- Treatment applied: depreciation of the month of disposal must already be posted (the full month is charged); a later disposal date than the posted months, or an earlier one, is refused. This is a fixed treatment, not yet a company option (NOT DONE: option to charge no depreciation in the disposal month).
- Journal: debit accumulated depreciation, debit proceeds account (sale only), debit loss or credit gain, credit asset cost. Gain/loss account and proceeds account are chosen on the screen. Types: sale, scrap, donation.
- Not done: impairment (IAS 36), revaluation, components, partial disposal of a part, sale on credit with a receivable settlement flow.

## Components (C4a-3, migration 092)
- IAS 16 requires parts with different useful lives to be depreciated separately. A component here is a normal asset row linked to its parent (`parent_asset_id`) with its own class, life, salvage, method and start convention.
- The split is allowed only while the parent has no posted depreciation and no review. The carved cost is deducted from the parent cost. Parent cost plus components equals the original cost.
- If the component class uses a different asset account, a posted journal moves the cost (debit component class account, credit parent class account). Same account: no journal.
- A component cannot be split again. A parent with undisposed components cannot be disposed first.
- `fixed_asset_components` is append-only (trigger). A wrong split before any depreciation is undone by the rollback steps in the migrations runbook, not from the screen. After depreciation starts, a part replacement is a new asset plus disposal of the old one.
- NOT BUILT: splitting after depreciation started (needs reallocation of accumulated depreciation), replacement-part recognition workflow, inspection/major-overhaul parts.

## Impairment (C4a-4, migration 093)
- Source opened: IAS 36 on ifrs.org (page retrieved only up to before the reversal paragraphs). Verified: assess indications at each reporting date; recoverable amount is the higher of fair value less costs of disposal and value in use; the carrying amount is reduced to it and the loss goes to profit or loss immediately; depreciation is then adjusted for future periods on the revised carrying amount over the remaining life.
- The company enters the recoverable amount and its basis. The system does not compute value in use and has no default rates.
- Entry: debit the company's impairment expense account, credit the class accumulated depreciation account. The asset carries `impaired` separately from accumulated depreciation; carrying amount = cost - accumulated depreciation - impaired. Disposal uses both.
- A review (new remaining life, residual value, method) is saved in the same transaction and applies from a month with no posted depreciation, so later months depreciate the revised carrying amount.
- BUILT (migration 098, scripts/verifyFixedAssets8.ts): reversal of an impairment loss. Source read in full: AASB 136 "Reversing an impairment loss" (para 110-125, https://standards.aasb.gov.au/node/3224), the Australian equivalent of IAS 36 in these paragraphs. The ifrs.org text itself was not read, so the paragraph numbers are NOT VERIFIED against IFRS. Rules applied: the company states what estimate changed (time passing alone is refused); the reversal stops at the carrying amount the asset would have had without the impairment (the cap is replayed from the original schedule); profit or loss; depreciation revised for the future; goodwill never reversed. Assets with a manual review not linked to an impairment, or with part replacements, are refused (cap not computable automatically).
- NOT BUILT: reversal for a cash-generating unit (pro rata allocation, excluding goodwill), revalued assets, revalued assets, EAS impairment text (not verified).

## Hardening (after C4a-4)
- Impairment requires posted depreciation through the test month for an asset that has started depreciating. Earlier live test data (LT-002 impairment dated 2026-12-01) was booked before this rule.
- Disposal gain goes only to a revenue/gain account, loss only to an expense/loss account (IAS 16: gain or loss is recognised in profit or loss).
