import { describe, it, expect } from 'vitest';
import {
  resolveCompanySelection, isCompanyConfirmed, readStoredCompanyId, writeStoredCompanyId,
} from '../companySelection.js';

// Behavioural proof for the company-selection lifecycle every company-scoped screen runs:
//   useState('')  ->  after the company list loads: restore the stored id  ->  persist a confirmed pick.
// Each mount() below replays exactly that sequence, so the assertions are about behaviour
// (what a remounted screen selects, what it sends, what it refuses to send) and not about source text.

const KEY = 'an.sales.selectedCompanyId';

function memStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => { map.set(k, v); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

interface Row { id: string; companyId: string }

function mount(opts: {
  storage: ReturnType<typeof memStorage>;
  list: { id: string }[];
  rows: Row[];
  canWrite?: boolean;
}) {
  const calls: { kind: 'load' | 'write'; companyId: string }[] = [];
  let selected = ''; // useState('')

  // the effect that runs once the company list has loaded
  const restoreAfterLoad = () => {
    selected = selected || resolveCompanySelection(opts.list, readStoredCompanyId(opts.storage, KEY));
    if (isCompanyConfirmed(opts.list, selected)) writeStoredCompanyId(selected, opts.storage, KEY);
  };
  const select = (id: string) => {
    selected = id;
    if (isCompanyConfirmed(opts.list, selected)) writeStoredCompanyId(selected, opts.storage, KEY);
  };
  const canWriteConfirmed = () => (opts.canWrite ?? true) && isCompanyConfirmed(opts.list, selected);
  const loadRows = () => {
    calls.push({ kind: 'load', companyId: selected });
    return opts.rows.filter((r) => r.companyId === selected);
  };
  const write = () => {
    if (!canWriteConfirmed()) return 'blocked';
    calls.push({ kind: 'write', companyId: selected });
    return 'sent';
  };

  return { restoreAfterLoad, select, loadRows, write, calls, canWriteConfirmed, get selected() { return selected; } };
}

const list = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
const rows: Row[] = [
  { id: 'r-c1-1', companyId: 'c1' },
  { id: 'r-c2-1', companyId: 'c2' },
];

describe('company selection lifecycle', () => {
  it('B1: a remounted screen comes back to the company the user picked, not the first company', () => {
    const storage = memStorage();

    const first = mount({ storage, list, rows });
    first.restoreAfterLoad();
    expect(first.selected).toBe('');            // nothing stored yet -> unselected, never list[0]
    first.select('c2');

    const second = mount({ storage, list, rows }); // unmount + remount of the same component
    second.restoreAfterLoad();
    expect(second.selected).toBe('c2');
    expect(second.loadRows().map((r) => r.id)).toEqual(['r-c2-1']);
  });

  it('B2: a stored company that is no longer available is rejected, not silently replaced', () => {
    const storage = memStorage({ [KEY]: 'deleted-company' });
    const screen = mount({ storage, list, rows });
    screen.restoreAfterLoad();

    expect(screen.selected).toBe('');           // no fallback to c1
    expect(screen.canWriteConfirmed()).toBe(false);
    expect(screen.write()).toBe('blocked');
    expect(screen.calls).toEqual([]);           // nothing loaded or written for a company that is gone
    expect(storage.dump()[KEY]).toBe('deleted-company'); // the stale id is not rewritten as c1
  });

  it('B3: with no company confirmed every write is refused and no request is sent', () => {
    const storage = memStorage();
    const screen = mount({ storage, list, rows });
    screen.restoreAfterLoad();

    expect(screen.canWriteConfirmed()).toBe(false);
    expect(screen.write()).toBe('blocked');
    expect(screen.calls.filter((c) => c.kind === 'write')).toEqual([]);

    screen.select('c1');
    expect(screen.write()).toBe('sent');
    expect(screen.calls).toEqual([{ kind: 'write', companyId: 'c1' }]);
  });

  it('B4: switching company sends the new company only, and the previous company data is not carried over', () => {
    const storage = memStorage();
    const screen = mount({ storage, list, rows });
    screen.restoreAfterLoad();

    screen.select('c1');
    expect(screen.loadRows().map((r) => r.id)).toEqual(['r-c1-1']);

    screen.select('c2');
    expect(screen.loadRows().map((r) => r.id)).toEqual(['r-c2-1']);
    expect(screen.write()).toBe('sent');

    const afterSwitch = screen.calls.slice(-2);
    expect(afterSwitch).toEqual([
      { kind: 'load', companyId: 'c2' },
      { kind: 'write', companyId: 'c2' },
    ]);
    expect(screen.calls.some((c) => c.companyId === 'c1' && c.kind === 'write')).toBe(false);
  });

  it('B5: a read-only user stays unable to write even with a confirmed company', () => {
    const storage = memStorage();
    const screen = mount({ storage, list, rows, canWrite: false });
    screen.restoreAfterLoad();
    screen.select('c1');
    expect(screen.canWriteConfirmed()).toBe(false);
    expect(screen.write()).toBe('blocked');
    expect(screen.calls).toEqual([]);
  });
});
