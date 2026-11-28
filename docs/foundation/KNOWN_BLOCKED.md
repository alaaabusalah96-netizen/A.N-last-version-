# Known BLOCKED and failing items

Last battery run: 2026-11-28 17:03 Cairo, local, 182 scripts. All ran; 2 returned a nonzero code. Unit tests: 61 files, 356 tests, all passed (vitest).
Run it: `npm run build`, then `npm run test:foundation` with a local PostgreSQL (see `docs/ops/DB_MODES.md`); unit tests: `npx vitest run`.

| Item | Result | Reason (observed) | Status |
|---|---|---|---|
| `scripts/verifyBackupRestore1.ts` | BLOCKED (exit 1) | Local PostgreSQL server is 16 but the installed `pg_dump`/`pg_restore` client is major 14. The script prints PG_TOOL_VERSION_MISMATCH. | Environment limit of the local sandbox. The backup-restore drill was not run there. Not PASS. |
| `scripts/verifyScramVerifierFormat1.ts` | exit 2 inside the battery | Not investigated. Run alone on 2026-11-28 17:26 it printed 9 passed, 0 failed. | Open: cause of the nonzero code inside the battery is unknown. |

Not tested by any script yet (as of 2026-11-28):
- Screen tests of the standards panel with a non-admin user and the profile save (the screen was checked read-only with the platform admin).
- FIFO costing with a large number of layers through the UI.
- Accept-100-lines (reject 101) for several document types.
