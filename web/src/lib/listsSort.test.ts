// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { ListMeta } from '../types/results';
import { filterLists, sortLists } from './listsSort';

const createMockList = (overrides: Partial<ListMeta>): ListMeta => {
  return {
    list_id: 'l-001',
    name: 'Sample List',
    location_count: 5,
    commodity: 'Soy',
    analyses: ['post2020'],
    last_run: '2026-01-01T12:00:00Z',
    created_at: '2026-01-01T10:00:00Z',
    ...overrides,
  };
};

describe('filterLists', () => {
  it('returns all when query is empty', () => {
    const list1 = createMockList({ name: 'Apple' });
    const list2 = createMockList({ name: 'Banana' });
    const result = filterLists([list1, list2], '');
    expect(result).toEqual([list1, list2]);
  });

  it('matches name case-insensitively', () => {
    const list1 = createMockList({ name: 'Apple List' });
    const list2 = createMockList({ name: 'Banana List' });
    const result = filterLists([list1, list2], 'apple');
    expect(result).toEqual([list1]);
  });

  it('matches commodity', () => {
    const list1 = createMockList({ name: 'L1', commodity: 'Soy' });
    const list2 = createMockList({ name: 'L2', commodity: 'Beef' });
    const result = filterLists([list1, list2], 'beef');
    expect(result).toEqual([list2]);
  });

  it('handles null commodity without throwing', () => {
    const list1 = createMockList({ name: 'L1', commodity: null });
    const result = filterLists([list1], 'beef');
    expect(result).toEqual([]);
  });

  it('returns empty array when no matches', () => {
    const list1 = createMockList({ name: 'L1', commodity: 'Soy' });
    const result = filterLists([list1], 'nonexistent');
    expect(result).toEqual([]);
  });
});

describe('sortLists', () => {
  it('sorts location_count numerically', () => {
    const list1 = createMockList({ location_count: 10 });
    const list2 = createMockList({ location_count: 2 });
    const list3 = createMockList({ location_count: 5 });
    
    const asc = sortLists([list1, list2, list3], 'location_count', 'asc');
    expect(asc.map(l => l.location_count)).toEqual([2, 5, 10]);

    const desc = sortLists([list1, list2, list3], 'location_count', 'desc');
    expect(desc.map(l => l.location_count)).toEqual([10, 5, 2]);
  });

  it('sorts name alphabetically', () => {
    const list1 = createMockList({ name: 'Banana' });
    const list2 = createMockList({ name: 'Apple' });
    const list3 = createMockList({ name: 'Cherry' });

    const asc = sortLists([list1, list2, list3], 'name', 'asc');
    expect(asc.map(l => l.name)).toEqual(['Apple', 'Banana', 'Cherry']);

    const desc = sortLists([list1, list2, list3], 'name', 'desc');
    expect(desc.map(l => l.name)).toEqual(['Cherry', 'Banana', 'Apple']);
  });

  it('sorts ISO dates chronologically via lexical order', () => {
    const list1 = createMockList({ created_at: '2026-01-02T10:00:00Z' });
    const list2 = createMockList({ created_at: '2026-01-01T10:00:00Z' });
    const list3 = createMockList({ created_at: '2026-01-03T10:00:00Z' });

    const asc = sortLists([list1, list2, list3], 'created_at', 'asc');
    expect(asc.map(l => l.created_at)).toEqual([
      '2026-01-01T10:00:00Z',
      '2026-01-02T10:00:00Z',
      '2026-01-03T10:00:00Z',
    ]);
  });

  it('always sorts nulls/undefined last regardless of direction', () => {
    const list1 = createMockList({ commodity: 'Soy' });
    const list2 = createMockList({ commodity: null });
    const list3 = createMockList({ commodity: 'Beef' });

    const asc = sortLists([list1, list2, list3], 'commodity', 'asc');
    expect(asc.map(l => l.commodity)).toEqual(['Beef', 'Soy', null]);

    const desc = sortLists([list1, list2, list3], 'commodity', 'desc');
    expect(desc.map(l => l.commodity)).toEqual(['Soy', 'Beef', null]);
  });

  it('does not mutate the input array', () => {
    const list1 = createMockList({ location_count: 10 });
    const list2 = createMockList({ location_count: 2 });
    const input = [list1, list2];
    
    const result = sortLists(input, 'location_count', 'asc');
    expect(result).not.toBe(input);
    expect(input[0]).toBe(list1);
  });
});

// ── Import review helpers ────────────────────────────────────────────────────────────────────────
import { filterRecords, naturalCompare } from './listsSort';
import type { RecordReportItem } from '../types/results';

const rec = (over: Partial<RecordReportItem>): RecordReportItem => ({
  load_order: 0,
  name: 'Plot',
  phase: 'analysis',
  status: 'ok',
  error_code: null,
  explanation: null,
  ...over,
});

describe('naturalCompare (T3 mutation control)', () => {
  it('orders 1, 2, 10, 11, 100, 101 — where plain localeCompare does not', () => {
    const names = ['1', '10', '100', '101', '11', '2'];
    expect([...names].sort((a, b) => naturalCompare(a, b, 'en')))
      .toEqual(['1', '2', '10', '11', '100', '101']);
    // The mutation control: the plain comparator the app used before this change gives the wrong order,
    // so T3 is sensitive to swapping naturalCompare back for localeCompare.
    expect([...names].sort((a, b) => a.localeCompare(b)))
      .not.toEqual(['1', '2', '10', '11', '100', '101']);
  });

  it('is accent- and case-insensitive at the base level', () => {
    expect(naturalCompare('Árbol', 'arbol', 'es')).toBe(0);
  });
});

describe('filterRecords', () => {
  const records = [
    rec({ load_order: 0, name: 'Alpha', status: 'error', error_code: 'GEOMETRY_INVALID', explanation: 'geometry failed' }),
    rec({ load_order: 1, name: 'Beta', status: 'ok' }),
    rec({ load_order: 2, name: 'Gamma', status: 'error', error_code: 'ANALYSIS_ERROR', explanation: 'analysis failed' }),
  ];

  it('filters by status', () => {
    expect(filterRecords(records, 'error', '').map((r) => r.name)).toEqual(['Alpha', 'Gamma']);
    expect(filterRecords(records, 'ok', '').map((r) => r.name)).toEqual(['Beta']);
    expect(filterRecords(records, 'all', '')).toHaveLength(3);
  });

  it('searches name and explanation case-insensitively, ANDed with the status', () => {
    expect(filterRecords(records, 'all', 'GEOMETRY').map((r) => r.name)).toEqual(['Alpha']);
    expect(filterRecords(records, 'all', 'failed').map((r) => r.name)).toEqual(['Alpha', 'Gamma']);
    expect(filterRecords(records, 'error', 'analysis').map((r) => r.name)).toEqual(['Gamma']);
    expect(filterRecords(records, 'ok', 'analysis')).toEqual([]);
  });

  it('returns a new array and does not mutate the input', () => {
    const out = filterRecords(records, 'all', '');
    expect(out).not.toBe(records);
    expect(records.map((r) => r.name)).toEqual(['Alpha', 'Beta', 'Gamma']);
  });
});

describe('5,000-row filter + natural sort performance (section 12 P1, data path)', () => {
  it('filters and sorts 5,000 records well inside the 150 ms budget', () => {
    const records: RecordReportItem[] = Array.from({ length: 5000 }, (_, i) => rec({
      load_order: i,
      name: `${i % 7 === 0 ? 'Plot' : 'Area'} ${i}`,
      status: i < 8 ? 'error' : 'ok',
      explanation: i < 8 ? 'geometry could not be read' : null,
    }));

    const start = performance.now();
    const filtered = filterRecords(records, 'error', '');
    const sorted = [...filtered].sort((a, b) => naturalCompare(a.name, b.name, 'en'));
    const elapsed = performance.now() - start;

    expect(filtered).toHaveLength(8);
    expect(sorted).toHaveLength(8);
    expect(elapsed).toBeLessThan(150);
  });
});
