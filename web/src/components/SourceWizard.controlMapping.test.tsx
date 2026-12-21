// SPDX-License-Identifier: Apache-2.0
//
// The mapping table: every settings control reaches its home.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import Settings from './Settings';
import { openAdvanced, openWizard } from '../test/settingsSources';
import {
  t,
  ROOT,
  V1,
  ALL,
  FAKE_X_ID,
  OK_CRED,
  NO_CRED,
  job,
  quiet,
  step,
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
  checkS3Credential: vi.fn(),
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
  checkS3Credential,
  getDownloadPreflight,
  getSourceDownload,
} from '../api/endpoints';

// ── the mapping table: every settings control reaches its home ───────────────────────────────────────────────────
// One row per control (old control -> new home). `reach` walks to the home; `ids` are the test ids present there.
// The check-for-updates, update-all and saved-setups controls live in the header.
type Row = { old: string; home: string; reach: 'card' | 'advanced' | 'wizardA' | 'wizardAcred' | 'wizardBversion' | 'wizardBcopy' | 'wizardBdest' | 'wizardBconfirm' | 'wizardC2' | 'wizardC3' | 'strip' | 'section'; ids: string[] };
const K = 'pixel_area';
export const MAPPING: Row[] = [
  { old: '<h3>{cfg_key}</h3>', home: 'card line 1 friendly name; raw key in Advanced', reach: 'advanced', ids: [`source-card-name-${K}`, `advanced-row-${K}`] },
  { old: 'SourceStatusLine reading/vintage/upstream sentence', home: 'card line 2 + status word; full sentence as tooltip + hidden text', reach: 'card', ids: [`source-using-${K}`, `source-status-word-${K}`, `source-currency-${K}`] },
  { old: 'cadenceLine, recommend.*, recommendNote', home: 'Recommended badge + helper, step 1', reach: 'wizardA', ids: [`wizard-path-b-${K}-recommended`, `wiz-${K}-b-help`] },
  { old: 'versionSelectLabel + versionUse + note + versionOption*', home: 'steps B3 and B6', reach: 'wizardBcopy', ids: [`version-use-${K}`] },
  { old: 'versionOptionFolder, versionFolderLabel/Note', home: 'path C (C2-C4)', reach: 'wizardC2', ids: [`adopt-path-${K}`] },
  { old: 'versionLatestAck', home: 'step A3 tick', reach: 'wizardA', ids: [`wizard-ack-${K}`] },
  { old: 'versionHistoryTitle/Row', home: 'Show older versions in step B3', reach: 'wizardBversion', ids: [`version-select-${K}`, `version-history-${K}`] },
  { old: 'adoptTitle, adoptPath', home: 'step C2', reach: 'wizardC2', ids: [`adopt-path-${K}-input`] },
  { old: 'adoptLink / adoptNoLink + notes', home: "step C3's two options", reach: 'wizardC3', ids: [`adopt-link-${K}`, `adopt-nolink-${K}`] },
  { old: 'sourceKind + sourceKindNote + otherKindKept', home: 'implied by path; raw select in Advanced', reach: 'advanced', ids: [`source-kind-${K}`] },
  { old: 'location, sourceFolderLabel/Helper, sourceBucketLabel/Helper, Browse', home: 'step B4 / C2; raw field in Advanced', reach: 'wizardBdest', ids: [`download-dest-${K}-input`, `download-dest-${K}-browse`] },
  { old: 'locationOriginLabel, credentialOriginLabel, regionLine, cliCheckTitle snippet', home: 'Advanced', reach: 'advanced', ids: [`source-location-origin-jrc_area`, `source-credential-origin-jrc_area`, `source-region-jrc_area`, `cli-check-jrc_area`] },
  { old: 'useManifestPath $ + notes + manifestFilled', home: 'folded into the A3 press; button kept in Advanced', reach: 'advanced', ids: [`use-manifest-path-jrc_area`] },
  { old: 'sourceCredentialShared', home: 'step A2/B2 helper', reach: 'wizardAcred', ids: [] },
  { old: 'accessKeyId, secretAccessKey, secretStatusLabel, checkCredentials + note + results', home: 'step A2/B2', reach: 'wizardAcred', ids: [`source-access-key-${K}`, `source-secret-${K}`, `check-credentials-${K}`] },
  { old: 'requesterPays checkbox', home: 'implied by path A/B on save; checkbox kept in Advanced', reach: 'advanced', ids: [`source-requester-pays-jrc_area`] },
  { old: 'testConnection $ + note + probeDetail + probeInstrument', home: 'runs inside the A3 press; button + detail kept in Advanced', reach: 'advanced', ids: [`test-connection-jrc_area`] },
  { old: 'saveSource + saveSourcePerAnalysisNote + saveNeedsTest', home: 'confirm buttons A3 / B6 / C4; raw Save in Advanced', reach: 'advanced', ids: [`save-source-${K}`, `save-source-per-analysis-jrc_area`] },
  { old: 'cost + privacy disclosure, cost-marker legend', home: 'Advanced, repeated in any $ step', reach: 'advanced', ids: ['source-cost-disclosure', 'cost-legend-dollar', 'cost-legend-per-analysis'] },
  { old: 'downloadForLocalUse dialog, destination, space, cost ack', home: 'steps B4 + B5', reach: 'wizardBconfirm', ids: [`download-ack-${K}`, `download-start-${K}`, `wizard-costs-${K}`] },
  { old: 'download queued/running/pause/resume/cancel/incomplete/complete', home: 'card progress strip', reach: 'strip', ids: ['download-job-int_dist', 'download-progress-int_dist', 'download-pause-int_dist', 'download-stop-int_dist'] },
  { old: 'localCopyUsing, sizeFromManifest', home: 'card line 2', reach: 'card', ids: [`source-using-${K}`] },
  { old: 'updatesTitle panel + updatesCheck $ + updatesChangedSummary', home: 'header Check for updates $ + per-card status words', reach: 'section', ids: ['check-updates', 'update-all', `source-status-word-${K}`] },
  { old: 'profiles.* (title, intro, select, load, save, rename, delete, as-of, ack)', home: 'header Save this setup / Go back to a saved setup; rename/delete/as-of in their dialogs', reach: 'section', ids: ['dataset-profiles', 'profile-select', 'profile-goback', 'profile-save-open'] },
];

describe('the mapping table (every old control reaches its new home)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    quiet(ALL, NO_CRED);
    vi.mocked(getSourceDownload).mockImplementation(async (k: string) => (k === 'int_dist' ? job({}) : null));
    vi.mocked(getDownloadPreflight).mockResolvedValue({ dir: ROOT, exists: true, is_dir: true, writable: true, free_bytes: 400 * 1024 ** 3 });
  });

  it('the table has one row per line of the design (24) and every row names a home with a reachable element', () => {
    expect(MAPPING).toHaveLength(24);
    for (const row of MAPPING) expect(row.home.length).toBeGreaterThan(0);
  });

  const reach = async (how: Row['reach']): Promise<HTMLElement> => {
    if (how === 'card' || how === 'strip' || how === 'section') return screen.findByTestId('settings-section-sources');
    if (how === 'advanced') {
      await openAdvanced();
      return screen.getByTestId('settings-section-sources');
    }
    const dialog = await openWizard(K);
    const walk = async (target: string, prep?: () => void) => {
      for (let i = 0; i < 6 && step(dialog) !== target; i += 1) {
        prep?.();
        if (step(dialog) === 'cred') {
          fireEvent.change(within(dialog).getByTestId(`source-access-key-${K}`), { target: { value: FAKE_X_ID } });
          fireEvent.change(within(dialog).getByTestId(`source-secret-${K}`), { target: { value: 'secret-x' } });
          vi.mocked(checkS3Credential).mockResolvedValueOnce({ ...OK_CRED, credential_origin: 'form' });
          fireEvent.click(within(dialog).getByTestId(`check-credentials-${K}`));
        }
        if (step(dialog) === 'dest') {
          fireEvent.change(within(dialog).getByTestId(`download-dest-${K}-input`), { target: { value: ROOT } });
        }
        if (step(dialog) === 'folder') fireEvent.change(within(dialog).getByTestId(`adopt-path-${K}-input`), { target: { value: '/mnt/d/x.zarr' } });
        await next(dialog, K);
      }
      expect(step(dialog)).toBe(target);
    };
    if (how === 'wizardA') {
      // stays on step 1 for the badge rows; the tick row walks to A3
      return dialog;
    }
    if (how === 'wizardAcred') {
      fireEvent.click(within(dialog).getByTestId(`wizard-path-a-${K}`));
      await walk('cred');
      return dialog;
    }
    if (how === 'wizardBversion') { pick(dialog, K, 'b'); await walk('version'); return dialog; }
    if (how === 'wizardBcopy') {
      pick(dialog, K, 'b');
      await walk('version');
      fireEvent.click(within(dialog).getByTestId(`wizard-version-${V1.version_id}`));
      await walk('confirmCopy');
      return dialog;
    }
    if (how === 'wizardBdest') { pick(dialog, K, 'b'); await walk('dest'); return dialog; }
    if (how === 'wizardBconfirm') { pick(dialog, K, 'b'); await walk('confirmB'); return dialog; }
    fireEvent.click(within(dialog).getByTestId(`wizard-path-c-${K}`));
    await walk(how === 'wizardC2' ? 'folder' : 'link');
    return dialog;
  };

  for (const row of MAPPING) {
    it(`${row.old} -> ${row.home}`, async () => {
      render(<Settings />);
      await screen.findByTestId(`source-card-${K}`);
      if (row.reach === 'strip') await screen.findByTestId('download-job-int_dist');
      let scope = await reach(row.reach);
      if (row.old === 'versionLatestAck') {
        fireEvent.click(within(scope).getByTestId(`wizard-path-a-${K}`));
        for (let i = 0; i < 4 && step(scope) !== 'confirmA'; i += 1) {
          if (step(scope) === 'cred') {
            fireEvent.change(within(scope).getByTestId(`source-access-key-${K}`), { target: { value: FAKE_X_ID } });
            fireEvent.change(within(scope).getByTestId(`source-secret-${K}`), { target: { value: 'secret-x' } });
            vi.mocked(checkS3Credential).mockResolvedValueOnce({ ...OK_CRED, credential_origin: 'form' });
            fireEvent.click(within(scope).getByTestId(`check-credentials-${K}`));
          }
          await next(scope, K);
        }
      }
      if (row.old === 'sourceCredentialShared') expect(within(scope).getByText(t('settings.wizard.credHelp'))).toBeTruthy();
      if (row.reach === 'card' || row.reach === 'strip' || row.reach === 'section' || row.reach === 'advanced') scope = document.body;
      for (const idv of row.ids) {
        const el = scope.querySelector(`[data-testid="${idv}"]`) ?? scope.querySelector(`[id="${idv}"]`);
        expect(el, `${row.old}: ${idv}`).not.toBeNull();
      }
      await act(async () => { await Promise.resolve(); });
    });
  }
});
