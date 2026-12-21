// SPDX-License-Identifier: Apache-2.0

// Drives the real ResultsShell through the A (alerts, seeded ok) -> B (no alerts) -> A revisit
// sequence under settled (one-navigation-at-a-time) navigation and observes whether returning to A
// re-fires the preseed fetch (getAlerts for A) and re-seeds alertRange non-null from the resolved
// server window.
//
// What this checks:
//   * On a settled revisit the stale guard can no longer short-circuit, so the preseed re-runs:
//     getAlerts('A') is invoked a second time on return (count 2), and, when that fetch resolves
//     (the mock always resolves), alertRange is re-seeded non-null to getPostTclRange(WINDOW_FIXTURE).
// What it does not check:
//   * That getAlerts resolves under every outcome. A rejection is swallowed by the ResultsShell catch,
//     leaving alertRange null; that outcome is identical to fresh arrival and is out of scope (no retry).
//     Spinner termination therefore rides on the fetch settling.
//   * Any property under overlapping A->B->A navigation: fetchList is not active-guarded, and no
//     cancellation or request-generation guard is added here.
//
// The failing signal when the behaviour regresses is the `expected 1 to be 2` assertion, not a
// module-not-found collection error.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';

// A render-time probe records the alertRange prop each child tab receives, so the non-null re-seed is
// asserted directly (not merely inferred from the getAlerts call count). vi.hoisted lets the mock
// factories capture it.
const probe = vi.hoisted(() => ({ postRange: undefined as unknown, alertsRange: undefined as unknown }));

vi.mock('../api/endpoints', () => ({ getLists: vi.fn(), getAlerts: vi.fn() }));
vi.mock('./PostTab', () => ({
  default: (props: { alertRange: unknown }) => { probe.postRange = props.alertRange; return null; },
}));
vi.mock('./AlertsTab', () => ({
  default: (props: { alertRange: unknown }) => { probe.alertsRange = props.alertRange; return null; },
}));
vi.mock('../lib/meta', () => ({ useShowEudrBadge: () => false }));

import ResultsShell from './ResultsShell';
import { getLists, getAlerts } from '../api/endpoints';
// Real (un-mocked): compute the exact expected re-seed from the server window.
import { getPostTclRange } from '../lib/dateRangePresets';

const WINDOW_FIXTURE = { floor: '2024-01-01', stamp: '2024-06-30' };
const EXPECTED_SEED = getPostTclRange(WINDOW_FIXTURE as any);

const LIST_A = { list_id: 'A', name: 'List A', location_count: 1, commodity: null,
  analyses: ['post2020', 'alerts'], last_run: null, created_at: null, status: 'COMPLETE', computed: 1, total: 1 };
const LIST_B_NOALERTS = { list_id: 'B', name: 'List B', location_count: 1, commodity: null,
  analyses: ['post2020'], last_run: null, created_at: null, status: 'COMPLETE', computed: 1, total: 1 };
const LIST_B_ALERTS = { list_id: 'B', name: 'List B', location_count: 1, commodity: null,
  analyses: ['post2020', 'alerts'], last_run: null, created_at: null, status: 'COMPLETE', computed: 1, total: 1 };

function Nav() {
  const navigate = useNavigate();
  return (
    <div>
      <button onClick={() => navigate('/results/A')}>go-A</button>
      <button onClick={() => navigate('/results/B')}>go-B</button>
    </div>
  );
}

function mountAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Nav />
      <Routes>
        <Route path="/results/:listId" element={<ResultsShell />} />
      </Routes>
    </MemoryRouter>,
  );
}

const alertsCallsFor = (id: string) =>
  vi.mocked(getAlerts).mock.calls.filter((c) => c[0] === id).length;

describe('revisit re-seed, real ResultsShell producer, SETTLED navigation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    probe.postRange = undefined;
    probe.alertsRange = undefined;
    vi.mocked(getAlerts).mockResolvedValue({ window: WINDOW_FIXTURE } as any);
  });

  it('A(alerts)->B(NO alerts)->A re-INVOKES the preseed AND re-seeds alertRange non-null on return', async () => {
    vi.mocked(getLists).mockResolvedValue([LIST_A, LIST_B_NOALERTS] as any);

    mountAt('/results/A');
    await screen.findByText('List A');
    await waitFor(() => expect(alertsCallsFor('A')).toBe(1));            // initial seed INVOKED
    await waitFor(() => expect(probe.postRange).toEqual(EXPECTED_SEED)); // initial re-seed non-null

    fireEvent.click(screen.getByText('go-B'));
    await screen.findByText('List B');

    fireEvent.click(screen.getByText('go-A'));
    await screen.findByText('List A');

    // On a settled return the preseed must be invoked again (the stale guard must not strand a pending
    // fetch). A guard that short-circuits leaves the count at 1.
    await waitFor(() => expect(alertsCallsFor('A')).toBe(2));
    // The resolved window re-seeds alertRange (not stranded null).
    await waitFor(() => expect(probe.postRange).toEqual(EXPECTED_SEED));
    expect(probe.postRange).not.toBeNull();
  });

  it('NEGATIVE CONTROL: A(alerts)->B(ALERTS)->A re-seeds even on buggy code', async () => {
    // With an alerts-enabled intermediary, B overwrites hasSeededRef to "B", so the guard no longer
    // matches "A" on return; this passes regardless of the fix and shows the revisit check isolates the
    // no-alerts-intermediary case specifically.
    vi.mocked(getLists).mockResolvedValue([LIST_A, LIST_B_ALERTS] as any);

    mountAt('/results/A');
    await screen.findByText('List A');
    await waitFor(() => expect(alertsCallsFor('A')).toBe(1));

    fireEvent.click(screen.getByText('go-B'));
    await screen.findByText('List B');
    await waitFor(() => expect(alertsCallsFor('B')).toBe(1));

    fireEvent.click(screen.getByText('go-A'));
    await screen.findByText('List A');
    await waitFor(() => expect(alertsCallsFor('A')).toBe(2));
  });
});
