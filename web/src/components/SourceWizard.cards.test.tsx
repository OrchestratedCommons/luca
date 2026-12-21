// SPDX-License-Identifier: Apache-2.0
//
// The collapsed source cards, friendly names in five locales, the description line while a source is unconfigured,
// and keyboard and accessibility of the wizard.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Settings from './Settings';
import { day } from '../lib/dataUsed';
import { openAdvanced, openWizard } from '../test/settingsSources';
import en from '../locales/en/common.json';
import es from '../locales/es/common.json';
import fr from '../locales/fr/common.json';
import id from '../locales/id/common.json';
import pt from '../locales/pt/common.json';
import {
  t,
  ROOT,
  V2,
  ALL,
  writes,
  quiet,
  next,
  pick,
} from './SourceWizard.testSupport';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  getCredentialSettings: vi.fn(async () => ({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [] })),
  deleteStoredCredential: vi.fn(),
  putProviderCredential: vi.fn(),
  putSourceSetting: vi.fn(),
  probeSourceSetting: vi.fn(),
  probeProviderCredential: vi.fn(),
  getMemorySettings: vi.fn(async () => undefined),
  putMemorySettings: vi.fn(),
  getFsList: vi.fn(async () => undefined),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(async () => undefined),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(async () => undefined),
  checkS3Credential: vi.fn(async () => undefined),
  readUpstreamManifest: vi.fn(),
  selectSourceVersion: vi.fn(),
  adoptSourceFolder: vi.fn(),
  getDatasetProfiles: vi.fn(),
  getUpdatePlan: vi.fn(async () => ({ checked_at: null, datasets: [] })),
  postUpdateAll: vi.fn(),
  resolveDatasetProfile: vi.fn(),
  applyDatasetProfile: vi.fn(),
  saveDatasetProfile: vi.fn(),
  renameDatasetProfile: vi.fn(),
  deleteDatasetProfile: vi.fn(),
  getLocalData: vi.fn(() => Promise.reject(new Error('unmocked getLocalData'))),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import {
  getSourceSettings,
} from '../api/endpoints';

describe('the collapsed cards', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });

  it('with all datasets configured, 6 cards, each at most 3 text rows and exactly two buttons (Change, See versions); no $ on any card', async () => {
    quiet(ALL.map((s) => (s.cfg_key === 'tcl_year' ? { ...s, location: `${ROOT}/tcl_year.zarr` } : s)));
    render(<Settings />);
    const grid = await screen.findByTestId('source-cards');
    await waitFor(() => expect(within(grid).getAllByRole('article')).toHaveLength(6));
    for (const s of ALL) {
      const card = within(grid).getByTestId(`source-card-${s.cfg_key}`);
      expect(within(card).getAllByRole('button').map((b) => b.getAttribute('data-testid'))).toEqual([`source-change-${s.cfg_key}`, `source-see-versions-${s.cfg_key}`]);
      expect(card.textContent).not.toContain('$');
      // rows: the name, the Using line, the status row (+ the description line only while unconfigured, + the
      // "Used by" line on the Pixel area card alone)
      const rows = Array.from(card.children).filter((el) => (el.textContent ?? '').trim() !== '');
      expect(rows.length).toBeLessThanOrEqual(s.cfg_key === 'pixel_area' ? 4 : 3);
    }
  });

  it('no field, select, checkbox or path string of the old card is in the DOM until Change or Advanced is opened', async () => {
    render(<Settings />);
    const section = await screen.findByTestId('settings-section-sources');
    await within(section).findByTestId('source-card-pixel_area');
    const grid = within(section).getByTestId('source-cards');
    expect(grid.querySelectorAll('input, select, textarea').length).toBe(0);
    expect(within(section).queryByTestId('sources-advanced-body')).toBeNull();
    for (const s of ALL) {
      if (s.location) expect(section.textContent).not.toContain(s.location);
      for (const id of ['source-kind', 'source-location', 'source-folder', 'use-manifest-path', 'test-connection', 'save-source', 'source-access-key', 'source-secret', 'check-credentials', 'version-select', 'adopt-path', 'download-open', 'size']) {
        expect(screen.queryByTestId(`${id}-${s.cfg_key}`)).toBeNull();
      }
    }
    // opening Advanced brings the raw rows
    await openAdvanced();
    expect(screen.getByTestId('source-kind-pixel_area')).toBeTruthy();
  });

  it('check_failed reads "Not checked" (never "Up to date") with the failure sentence incl. its cause as hidden text', async () => {
    render(<Settings />);
    const word = await screen.findByTestId('source-status-word-jrc_area');
    expect(word.textContent).toBe(t('settings.card.statusNotChecked'));
    expect(word.textContent).not.toBe(t('settings.card.statusUpToDateNoDate'));
    const hidden = screen.getByTestId('source-currency-jrc_area');
    expect(hidden.className).toContain('visually-hidden');
    expect(hidden.textContent).toContain(t('settings.upstreamCause.network'));
    // the other honest words
    expect(screen.getByTestId('source-status-word-pixel_area').textContent).toBe(t('settings.card.statusUpToDateNoDate'));
    expect(screen.getByTestId('source-status-word-tcl_drivers').textContent).toBe(t('settings.card.statusNewer'));
    expect(screen.getByTestId('source-status-word-sbtn_area').textContent).toBe(t('settings.card.statusNotChecked'));
    expect(screen.queryByTestId('source-status-word-tcl_year')).toBeNull(); // nothing configured: no status word
  });

  it('card Using lines per state; an unconfigured dataset shows its description as a visible third line', async () => {
    render(<Settings />);
    expect((await screen.findByTestId('source-using-int_dist')).textContent).toBe(t('settings.card.usingS3'));
    expect(screen.getByTestId('source-using-pixel_area').textContent).toBe(t('settings.card.usingCopy', { date: day(V2.updatetime) }));
    expect(screen.getByTestId('source-using-tcl_drivers').textContent).toBe(t('settings.card.usingCopyOld', { date: day('2026-01-05T00:00:00Z') }));
    expect(screen.getByTestId('source-using-sbtn_area').textContent).toBe(t('settings.card.usingFolder'));
    expect(screen.getByTestId('source-using-tcl_year').textContent).toBe(t('settings.card.notSetUp'));
    expect(screen.getByTestId('source-about-tcl_year').textContent).toBe(t('settings.datasetAbout.tcl_year'));
    expect(screen.queryByTestId('source-about-pixel_area')).toBeNull(); // configured: tooltip only
    expect(screen.getByTestId('source-card-name-pixel_area').getAttribute('title')).toBe(t('settings.datasetAbout.pixel_area'));
  });

  it('the loading and endpoint-error rows; Retry re-reads', async () => {
    vi.mocked(getSourceSettings).mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ sources: ALL } as any);
    render(<Settings />);
    expect(screen.getByTestId('sources-loading').textContent).toBe(t('settings.card.loading'));
    const err = await screen.findByTestId('sources-load-error');
    expect(err.textContent).toContain(t('settings.card.loadError'));
    fireEvent.click(within(err).getByTestId('sources-retry'));
    await screen.findByTestId('source-card-pixel_area');
    expect(screen.queryByTestId('sources-load-error')).toBeNull();
  });
});

describe('friendly names (names match the WRI manifest)', () => {
  it('jrc_area = JRC global forest cover 2020, sbtn_area = SBTN natural forests; every key named and described in all 5 locales', () => {
    expect(en.settings.datasetName.jrc_area).toBe('JRC global forest cover 2020');
    expect(en.settings.datasetName.sbtn_area).toBe('SBTN natural forests');
    expect(en.settings.datasetAbout.jrc_area).toContain('v2020.3');
    expect(en.settings.datasetAbout.jrc_area.toLowerCase()).not.toContain('tropical');
    expect(en.settings.datasetAbout.sbtn_area).toContain('natural forests');
    for (const cat of [en, es, fr, id, pt]) {
      for (const key of ['pixel_area', 'sbtn_area', 'jrc_area', 'int_dist', 'tcl_drivers', 'tcl_year']) {
        expect((cat.settings.datasetName as Record<string, string>)[key]).toBeTruthy();
        expect((cat.settings.datasetAbout as Record<string, string>)[key]).toBeTruthy();
      }
      expect(Object.keys(cat.settings.wizard).sort()).toEqual(Object.keys(en.settings.wizard).sort());
      expect(Object.keys(cat.settings.card).sort()).toEqual(Object.keys(en.settings.card).sort());
    }
  });

  it('the card shows the friendly name; the raw key stays in the Advanced row', async () => {
    vi.resetAllMocks();
    quiet();
    render(<Settings />);
    expect((await screen.findByTestId('source-card-name-jrc_area')).textContent).toBe('JRC global forest cover 2020');
    await openAdvanced();
    expect(within(screen.getByTestId('advanced-row-jrc_area')).getByRole('heading').textContent).toBe('jrc_area');
  });
});

describe('keyboard and accessibility', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });

  it('the dialog is modal and labelled; the step heading takes focus on open and on each step; Tab is trapped; Esc cancels and focus returns to Change', async () => {
    render(<Settings />);
    const change = await screen.findByTestId('source-change-int_dist');
    change.focus();
    fireEvent.click(change);
    const dialog = await screen.findByTestId('wizard-int_dist');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const labelled = (dialog.getAttribute('aria-labelledby') ?? '').split(' ');
    expect(labelled).toEqual(['wizard-name-int_dist', 'wizard-step-int_dist', 'wizard-heading-int_dist']);
    expect(within(dialog).getByTestId('wizard-step-count-int_dist').getAttribute('aria-live')).toBe('polite');
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByTestId('wizard-heading-int_dist')));
    // choice step: a radiogroup inside a fieldset with a legend carrying the question; helpers wired by aria-describedby
    const group = within(dialog).getByTestId('wizard-choice-int_dist');
    expect(group.tagName).toBe('FIELDSET');
    expect(group.querySelector('legend')?.textContent).toBe(t('settings.wizard.chooseQuestion', { name: t('settings.datasetName.int_dist') }));
    const radioA = within(dialog).getByTestId('wizard-path-a-int_dist');
    expect(document.getElementById(radioA.getAttribute('aria-describedby') ?? '')?.textContent).toBe(t('settings.wizard.optionAHelp'));
    // Tab from the last control wraps to the first
    const buttons = within(dialog).getAllByRole('button').filter((b) => !(b as HTMLButtonElement).disabled);
    const last = buttons[buttons.length - 1];
    last.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).not.toBe(last);
    expect(dialog.contains(document.activeElement)).toBe(true);
    // a step change moves focus to the new heading
    pick(dialog, 'int_dist', 'a');
    await next(dialog, 'int_dist');
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByTestId('wizard-heading-int_dist')));
    expect(within(dialog).getByTestId('wizard-heading-int_dist').textContent).toBe(t('settings.wizard.confirmATitle', { name: t('settings.datasetName.int_dist') }));
    // Esc cancels; focus returns to Change
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('wizard-int_dist')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('source-change-int_dist')));
    expect(writes()).toBe(0);
  });

  it('the path-A confirm carries no $ (its cost sentence is text above the buttons); the disabled reason is text, never only a title', async () => {
    render(<Settings />);
    const dialog = await openWizard('int_dist');
    pick(dialog, 'int_dist', 'a');
    await next(dialog, 'int_dist');
    const confirm = within(dialog).getByTestId('wizard-confirm-a-int_dist');
    expect(confirm.textContent).toBe(t('settings.wizard.confirmAButton'));
    expect(within(dialog).getByTestId('wizard-billed-now-int_dist').textContent).toBe(t('settings.wizard.confirmABilledNow', { button: t('settings.wizard.confirmAButton') }));
    expect(confirm.getAttribute('aria-describedby')).toBe('wizard-reason-int_dist');
    expect(within(dialog).getByTestId('wizard-reason-int_dist').textContent).toBe(t('settings.wizard.ackMissing'));
    expect(confirm.getAttribute('title')).toBeNull();
  });
});
