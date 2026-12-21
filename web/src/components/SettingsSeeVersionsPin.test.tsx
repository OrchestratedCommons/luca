// SPDX-License-Identifier: Apache-2.0
//
// See versions focuses the targeted section's own heading,
// including a non-configured (legacy) group; a section follows defaultOpen after mount.
vi.hoisted(() => { process.env.TZ = 'UTC'; });

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

import SettingsLocalData from './SettingsLocalData';
import SettingsVersionSection from './SettingsVersionSection';
import { seeVersions } from '../lib/sourceCard';
import type { DatasetVersions, VersionedLocalDataResponse } from '../types/versionHome';

vi.mock('../api/endpoints', () => ({
  getLocalData: vi.fn(),
  deleteLocalData: vi.fn(),
  putLocalDataMaxSize: vi.fn(),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import { getLocalData } from '../api/endpoints';

const group = (cfg_key: string): DatasetVersions => ({
  cfg_key, map_layer: null, configured: true, current_listed: true, lists_unrecorded: [], versions: [{ key: `k-${cfg_key}`, date: '2026-01-02', date_kind: 'manifest_updatetime', current: false, wri: null, lists: [], copies: [] }],
});
const payload = (): VersionedLocalDataResponse => ({
  entries: [],
  lists_state: 'ok',
  datasets: [group('int_dist'), group('old_folder')],
  cache_used_bytes: 0, other_bytes: 0, over_limit: false, max_gb: 50, max_gb_source: 'default',
});

beforeEach(() => { vi.resetAllMocks(); });

describe('See versions focus', () => {
  it('focuses the targeted dataset heading, configured and legacy', async () => {
    vi.mocked(getLocalData).mockResolvedValue(payload() as never);
    render(<SettingsLocalData />);
    await screen.findByTestId('local-data-table');
    // The table being on screen does not mean the sections' listeners are bound (a passive effect of the same
    // commit): flush the pending effects first, or the event finds no handler and falls back to the page title.
    await act(async () => {});
    act(() => { seeVersions('int_dist'); });
    expect(document.activeElement?.id).toBe('versions-int_dist');
    act(() => { seeVersions('old_folder'); });
    expect(document.activeElement?.id).toMatch(/^versions-legacy-\d+$/);
    act(() => { seeVersions('nothing_mounted'); });
    expect(document.activeElement?.id).toBe('local-data-title');
  });
});

describe('SettingsVersionSection defaultOpen', () => {
  const el = (open: boolean) => (
    <SettingsVersionSection gid="g" cfgKey="g" name="G" summary="s" defaultOpen={open}><p>body</p></SettingsVersionSection>
  );
  it('opens when defaultOpen turns true after mount, and keeps a user toggle otherwise', () => {
    const { rerender } = render(el(false));
    expect(screen.getByTestId('local-section-body-g').hidden).toBe(true);
    rerender(el(true));
    expect(screen.getByTestId('local-section-body-g').hidden).toBe(false);
    fireEvent.click(screen.getByTestId('local-section-toggle-g'));
    expect(screen.getByTestId('local-section-body-g').hidden).toBe(true);
    rerender(el(true));
    expect(screen.getByTestId('local-section-body-g').hidden).toBe(true);
  });
});

const OLD_SHARED: Record<string, string> = {
  en: 'even the version in use',
  es: 'incluso la versión en uso',
  fr: 'même la version utilisée',
  id: 'juga versi terpakai',
  pt: 'até a versão em uso',
};

describe('chipKind.shared eviction wording', () => {
  it('en states the four eviction-policy facts without contradiction', async () => {
    const en = (await import('../locales/en/common.json')).default as any;
    const text: string = en.settings.localData.chipKind.shared;
    expect(text).not.toMatch(/even the version in use/);
    expect(text).not.toMatch(/never cell size or one in use/);
    expect(text).toMatch(/alerts? (are deleted )?before other datasets/);
    expect(text).toMatch(/even the alert version in use for new runs/);
    expect(text).toMatch(/other datasets.{0,40}version in use for new runs/);
    expect(text).toMatch(/cell size/);
    expect(text).toMatch(/a running job is reading/);
    expect(text).toMatch(/never deleted/);
  });

  it.each(['en', 'es', 'fr', 'id', 'pt'])('%s shared text is rewritten and non-empty', async (loc) => {
    const mod: any = (await import(`../locales/${loc}/common.json`)).default;
    const text: string = mod.settings.localData.chipKind.shared;
    expect(text.length).toBeGreaterThan(40);
    expect(text).not.toContain(OLD_SHARED[loc]);
    if (loc === 'id') expect(text).not.toContain('/');
  });
});

import enCommon from '../locales/en/common.json';
import esCommon from '../locales/es/common.json';
import frCommon from '../locales/fr/common.json';
import idCommon from '../locales/id/common.json';
import ptCommon from '../locales/pt/common.json';

type Common = { settings: { localData: { chipKind: { shared: string } } } };
const shared = (c: unknown) => (c as Common).settings.localData.chipKind.shared;

describe('settings.localData.chipKind.shared eviction wording', () => {
  it('en says the alert version in use may be deleted, other datasets never lose the version in use', () => {
    expect(shared(enCommon)).toBe(
      'Made by the app as you run Lists. Counts toward the space limit. Over it, the app deletes the oldest first, alerts before other datasets. It may delete alert copies, even the alert version in use for new runs, unless a running job is reading them. For other datasets, the version in use for new runs and cell size are never deleted. A copy a running job is reading is never deleted, for any dataset.',
    );
    const t = shared(enCommon);
    expect(t).toMatch(/It may delete alert copies, even the alert version in use for new runs, unless a running job is reading them\./);
    expect(t).toMatch(/For other datasets, the version in use for new runs and cell size are never deleted\./);
    expect(t).toMatch(/A copy a running job is reading is never deleted, for any dataset\./);
  
  });
  it.each([['es', esCommon], ['fr', frCommon], ['id', idCommon], ['pt', ptCommon]])(
    '%s is non-empty and differs from en', (_l, c) => {
      expect(shared(c).trim()).not.toBe('');
      expect(shared(c)).not.toBe(shared(enCommon));
    },
  );
});
