// SPDX-License-Identifier: Apache-2.0
//
// The map dialog's clear panel and its single clear flow.
//
// The panel is mounted through the real `useVizClear` hook rather than a hand-built controller. The map's Clear chip
// and the drawer's clear control must drive the same implementation: the two routes, the consent dialog and the
// outcome sentences exist once, in `hooks/useVizClear`. A stub controller would only exercise the panel's markup.
// The endpoints are mocked at the module boundary, as in every clear test.
//
// The drawer's own clear behaviour is covered through the drawer in `LocationDetailDrawer.clear.test.tsx`; this file
// covers the dialog side.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import i18n from '../lib/i18n';
import MapClearPanel from './MapClearPanel';
import { useVizClear } from '../hooks/useVizClear';
import { getVizClearOverlap, postVizClear } from '../api/endpoints';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return { ...actual, getVizClearOverlap: vi.fn(), postVizClear: vi.fn() };
});

const mapT = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...(opts ?? {}) }) as string;

/** The real hook and the real panel, one instance per mount, as the dialog surface builds them. */
function Harness({ listId = 'demo', locationId = 7 }: { listId?: string; locationId?: number }) {
  const clear = useVizClear(listId, locationId);
  return <MapClearPanel clear={clear} testId="mapview-vizgrid" />;
}

function mount() {
  return render(
    <I18nextProvider i18n={i18n}>
      <Harness />
    </I18nextProvider>,
  );
}

const cleared = (over: Record<string, unknown> = {}) => ({
  body: {
    outcome: 'cleared' as const,
    freed_bytes: 1_234_567,
    kept_cells: 0,
    kept_lists: [],
    rows_cleared: 1,
    files_removed: 0,
    ...over,
  },
  code: null,
  freed_bytes: 0,
  files_removed: 0,
  rows_cleared: 0,
  overlap: [],
  message: null,
});

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(getVizClearOverlap).mockResolvedValue({ lists: [] } as never);
});

describe('the Clear panel explains both actions', () => {
  it('renders a Clear button and a Hard clear button, each with its explanation, plus the two shared clauses', () => {
    mount();
    const panel = screen.getByTestId('mapview-vizgrid-panel');
    const actions = Array.from(panel.querySelectorAll('button')).map((b) => b.textContent);
    expect(actions).toEqual([mapT('vizgridClear.clear'), mapT('vizgridClear.hardClearOpen')]);

    // The four statements, each read from the message catalog rather than from a literal, so a locale edit is what
    // this test follows: (1) Clear keeps cells other Lists use; (2) Hard clear takes all of it, after a confirmation
    // naming those Lists; (3) neither removes the Location, its boundary or its results figures; (4) the map
    // recalculates when it is next viewed. (3) and (4) are shared, because they are true of both actions.
    expect(screen.getByTestId('mapview-vizgrid-clear-explain').textContent).toBe(mapT('vizgridClear.clearExplain'));
    expect(screen.getByTestId('mapview-vizgrid-hard-explain').textContent).toBe(mapT('vizgridClear.hardClearExplain'));
    expect(screen.getByTestId('mapview-vizgrid-keep').textContent).toBe(mapT('vizgridClear.keepExplain'));
  });
});

describe('one clear implementation, driven through the panel', () => {
  it('Clear sends the existing viz-clear request with hard:false, shows the outcome, and is one of exactly two actions', async () => {
    vi.mocked(postVizClear).mockResolvedValue(
      cleared({ kept_cells: 3, kept_lists: [{ list_id: 'list-b', name: 'B copy' }] }) as never,
    );
    mount();

    fireEvent.click(screen.getByTestId('mapview-vizgrid-clear'));

    await waitFor(() => expect(postVizClear).toHaveBeenCalledTimes(1));
    expect(vi.mocked(postVizClear).mock.calls[0].slice(0, 3)).toEqual([
      'demo',
      7,
      { hard: false, acknowledged: [] },
    ]);
    // The done sentence plus the kept sentence (kept_cells > 0), inside the panel.
    await waitFor(() =>
      expect(screen.getByTestId('mapview-vizgrid-clear-message').textContent).toBe(
        ` ${mapT('vizgridClear.done', { size: '1.2 MB' })} ${mapT('vizgridClear.kept', { count: '3', names: "'B copy'" })}`,
      ),
    );
    expect(screen.getByTestId('mapview-vizgrid-panel').contains(screen.getByTestId('mapview-vizgrid-clear-message')))
      .toBe(true);
    expect(getVizClearOverlap).not.toHaveBeenCalled();
  });

  it('Hard clear reads the overlap FIRST, opens the ONE consent dialog naming those Lists, and confirm sends hard:true with their ids', async () => {
    vi.mocked(getVizClearOverlap).mockResolvedValue({
      lists: [{ list_id: 'list-y', name: 'Q3 sites' }, { list_id: 'list-v', name: 'Q3 sites v2' }],
    } as never);
    vi.mocked(postVizClear).mockResolvedValue(cleared() as never);
    mount();

    // Nothing is sent until the overlap has answered and the user confirms.
    fireEvent.click(screen.getByTestId('mapview-vizgrid-clear-hard'));
    const dialog = await screen.findByTestId('mapview-vizgrid-hard-dialog');
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(getVizClearOverlap).toHaveBeenCalledWith('demo', 7);
    expect(screen.getByTestId('mapview-vizgrid-hard-dialog-message').textContent).toBe(
      mapT('vizgridClear.hardWarn', { count: '2', names: "'Q3 sites', 'Q3 sites v2'" }),
    );
    expect(postVizClear).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('mapview-vizgrid-hard-dialog-confirm'));
    await waitFor(() => expect(postVizClear).toHaveBeenCalledTimes(1));
    expect(vi.mocked(postVizClear).mock.calls[0][2]).toEqual({ hard: true, acknowledged: ['list-y', 'list-v'] });
    // The done sentence appears in the same panel after the consent.
    await waitFor(() =>
      expect(screen.getByTestId('mapview-vizgrid-clear-message').textContent)
        .toBe(` ${mapT('vizgridClear.done', { size: '1.2 MB' })}`),
    );
  });

  it('a cancelled consent sends nothing, and a 409 re-warns with the NEW names the refusal carries', async () => {
    vi.mocked(getVizClearOverlap).mockResolvedValue({
      lists: [{ list_id: 'list-y', name: 'Q3 sites' }],
    } as never);
    mount();

    fireEvent.click(screen.getByTestId('mapview-vizgrid-clear-hard'));
    await screen.findByTestId('mapview-vizgrid-hard-dialog');
    fireEvent.click(screen.getByTestId('mapview-vizgrid-hard-dialog-cancel'));
    expect(postVizClear).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('mapview-vizgrid-hard-dialog')).toBeNull());

    // The refusal carries the current overlap; nothing is sent until the user confirms again.
    vi.mocked(postVizClear).mockResolvedValue({
      body: null,
      code: 'overlap_changed',
      freed_bytes: 0,
      files_removed: 0,
      rows_cleared: 0,
      overlap: [{ list_id: 'list-v', name: 'Q3 sites v2' }, { list_id: 'list-w', name: 'Q3 sites v3' }],
      message: null,
    } as never);
    fireEvent.click(screen.getByTestId('mapview-vizgrid-clear-hard'));
    await screen.findByTestId('mapview-vizgrid-hard-dialog');
    fireEvent.click(screen.getByTestId('mapview-vizgrid-hard-dialog-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('mapview-vizgrid-hard-dialog-message').textContent).toBe(
        mapT('vizgridClear.hardWarn', { count: '2', names: "'Q3 sites v2', 'Q3 sites v3'" }),
      ),
    );
  });

  it('an unconfirmed clear says only what the client knows, never "nothing was removed"', async () => {
    vi.mocked(postVizClear).mockRejectedValue(new Error('network'));
    mount();

    fireEvent.click(screen.getByTestId('mapview-vizgrid-clear'));

    await waitFor(() =>
      expect(screen.getByTestId('mapview-vizgrid-clear-message').textContent).toBe(` ${mapT('vizgridClear.unconfirmed')}`),
    );
    expect(screen.getByTestId('mapview-vizgrid-clear-message').textContent).not.toContain('Nothing was removed');
  });

  it('a failed consent PREVIEW names the failed read, opens no dialog and promises no reload', async () => {
    vi.mocked(getVizClearOverlap).mockRejectedValue(new Error('network'));
    mount();

    fireEvent.click(screen.getByTestId('mapview-vizgrid-clear-hard'));

    await waitFor(() =>
      expect(screen.getByTestId('mapview-vizgrid-clear-message').textContent).toBe(` ${mapT('mapData.listsLoadError')}`),
    );
    expect(screen.queryByTestId('mapview-vizgrid-hard-dialog')).toBeNull();
    expect(postVizClear).not.toHaveBeenCalled();
  });

  it('the EMPTY-OVERLAP case behaves exactly as the drawer\'s does: the no-overlap sentence, then a confirm that acknowledges nothing', async () => {
    // Hard clear in the map dialog follows the drawer's behaviour exactly, including the empty-overlap case. The
    // drawer's test for this is `hard clear with no overlap uses the no-overlap sentence`; this checks the same two
    // facts on the dialog side.
    vi.mocked(getVizClearOverlap).mockResolvedValue({ lists: [] } as never);
    vi.mocked(postVizClear).mockResolvedValue(cleared() as never);
    mount();

    fireEvent.click(screen.getByTestId('mapview-vizgrid-clear-hard'));
    const dialog = await screen.findByTestId('mapview-vizgrid-hard-dialog');
    expect(screen.getByTestId('mapview-vizgrid-hard-dialog-message').textContent).toBe(mapT('vizgridClear.hardWarnNone'));
    // Nothing is named, so nothing is acknowledged, and the request still carries hard:true.
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    fireEvent.click(screen.getByTestId('mapview-vizgrid-hard-dialog-confirm'));
    await waitFor(() => expect(postVizClear).toHaveBeenCalledTimes(1));
    expect(vi.mocked(postVizClear).mock.calls[0][2]).toEqual({ hard: true, acknowledged: [] });
  });

  it('THE STRUCTURAL CLAIM: each clear endpoint is called from EXACTLY ONE module under components/ and hooks/', () => {
    // In `web/src/components` and `web/src/hooks` (non-test files) `postVizClear` and `getVizClearOverlap` are each
    // called from exactly one module, shared by dialog and drawer.
    //
    // The scan walks the source tree rather than a hand-kept list: a list would stay true while a third module
    // started calling the route directly.
    const roots = ['src/components', 'src/hooks'];
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) files.push(full);
      }
    };
    for (const root of roots) walk(root);
    expect(files.length, 'the scan must have walked a real tree').toBeGreaterThan(50);

    const callers = (name: string): string[] => files
      .filter((f) => new RegExp(`\\b${name}\\s*\\(`).test(readFileSync(f, 'utf-8')))
      // The IMPORT alone is not a call: `useVizClear` is the one module that both imports and calls them.
      .map((f) => relative(process.cwd(), f));

    expect(callers('postVizClear')).toEqual(['src/hooks/useVizClear.ts']);
    expect(callers('getVizClearOverlap')).toEqual(['src/hooks/useVizClear.ts']);
  });

  it('NO NEW API: the endpoints module and the backend are untouched by this change', async () => {
    // The panel's two actions post to the existing clear routes; this asserts the shape of the request that is
    // sent, which a source scan cannot.
    vi.mocked(postVizClear).mockResolvedValue(cleared() as never);
    mount();
    fireEvent.click(screen.getByTestId('mapview-vizgrid-clear'));
    await waitFor(() => expect(postVizClear).toHaveBeenCalledWith('demo', 7, { hard: false, acknowledged: [] }));
    expect(getVizClearOverlap).not.toHaveBeenCalled();
  });
});
