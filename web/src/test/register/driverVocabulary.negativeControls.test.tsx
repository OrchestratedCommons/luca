// SPDX-License-Identifier: Apache-2.0

/**
 * Failing negative controls.
 *
 * Shape: two-armed, one variable. Each control runs the same real assertion helper twice:
 * once against the intact catalog/code (control arm: must be clean) and once against a
 * catalog/code with exactly one seeded defect (defect arm: must be red and must name the
 * offender). The defect arm is asserted red first in each test so a helper that silently
 * stopped exercising anything cannot pass by returning "nothing wrong".
 *
 * Covers the controls for driver headers, ordering, analysis-tag badges, the backend
 * driver-key parity check, updatability and the provisional marker.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { createInstance, type i18n as I18nInstance } from 'i18next';

vi.mock('../../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getExportUrl: vi.fn(() => ''),
  getLocationExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getLists: vi.fn(),
  renameList: vi.fn(),
  deleteList: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'test-list', rows: [] })),
  postVizTag: vi.fn(),
  postVizCancel: vi.fn(),
  postVizRetry: vi.fn(),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));
vi.mock('../../components/MapView', () => ({ default: () => null }));
vi.mock('../../components/ResumeUploadBanner', () => ({ default: () => null }));
vi.mock('../../lib/prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/prefs')>()),
  getDriversExpanded: vi.fn(() => true),
}));

import { getPost2020, getLocationDetail, getLists } from '../../api/endpoints';
import PostTab from '../../components/PostTab';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import ListsTable from '../../components/ListsTable';
import baseI18n, { resources } from '../../lib/i18n';
import { DRIVER_KEYS } from '../../lib/drivers';
import { missingVocabKeys } from '../../lib/vocabCoverage';
import { backendVocabSources } from '../backendVocabSources';

const LNG = 'es';

// ── catalog surgery ────────────────────────────────────────────────────────────
// A fresh i18next instance over a deep-cloned catalog. Production options are mirrored
// (fallbackLng: 'en'), so a removed key behaves exactly as it would in the app: the UI
// leaks English instead of the target language.
function instanceOver(mutate: (catalogs: any) => void, lng = LNG): I18nInstance {
  const catalogs = structuredClone(resources) as any;
  mutate(catalogs);
  const inst = createInstance();
  inst.use(initReactI18next).init({
    resources: catalogs,
    lng,
    fallbackLng: 'en',
    defaultNS: 'common',
    ns: Object.keys(catalogs.en ?? {}),
    initImmediate: false,
    interpolation: { escapeValue: false },
    returnNull: false,
    returnEmptyString: false,
    react: { useSuspense: false },
  });
  return inst;
}

const intact = () => instanceOver(() => {});

const tr = (key: string, lng: string, opts: Record<string, unknown> = {}) =>
  String(baseI18n.t(key, { ns: 'common', lng, ...opts }));

// ── fixtures ───────────────────────────────────────────────────────────────────
const DRIVER_AREAS = {
  driver_perm_agric_ha: 60,
  driver_hard_commod_ha: 20,
  driver_shift_cult_ha: 8,
  driver_logging_ha: 5,
  driver_wildfire_ha: 4,
  driver_settle_infra_ha: 2,
  driver_other_nat_ha: 1,
};

const mkRow = () => ({
  location_id: 1, name: 'Alpha', load_order: 1, status: 'ok', error: null,
  wire_state: 'Complete',
  centroid_lat: 0, centroid_lon: 0, total_area_ha: 100,
  sbtn_area_ha: 50, jrc_area_ha: 50, sbtn_loss_ha: 1, jrc_loss_ha: 1,
  sbtn_loss_by_year: { 2021: 1 }, jrc_loss_by_year: { 2021: 1 },
  ...DRIVER_AREAS,
  dominant_driver: 'Permanent agriculture · 60%',
  dominant_driver_key: 'perm_agric',
  dominant_share: 0.6, is_mixed: false, is_none: false, is_tie: false,
  sbtn_flag: true, jrc_flag: true,
});

const mkDetail = () => ({
  location_id: 1, name: 'Alpha', total_area_ha: 100,
  centroid_lat: null, centroid_lon: null,
  loss_by_year_sbtn: { 2021: 1 }, loss_by_year_jrc: { 2021: 1 },
  drivers: Object.fromEntries(DRIVER_KEYS.map((k) => [k, (DRIVER_AREAS as any)[`driver_${k}_ha`]])),
  dominant_driver: 'Permanent agriculture · 60%',
  dominant_driver_key: 'perm_agric', dominant_share: 0.6,
  is_mixed: false, is_none: false, is_tie: false,
  alert_area_ha: 0, sbtn_alert_area_ha: 0, jrc_alert_area_ha: 0,
  window_start: null, window_end: null,
});

const postTab = (
  <PostTab
    listId="test-list"
    analyses={['post2020']}
    lossYears={[2021, 2022, 2023, 2024, 2025]}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
  />
);

const drawer = (
  <LocationDetailDrawer listId="l1" locationId={1} isOpen onClose={() => {}} analyses={['post2020']} />
);

beforeEach(() => {
  vi.mocked(getPost2020).mockResolvedValue({ list_id: 'test-list', aggregate: null, rows: [mkRow()] } as any);
  vi.mocked(getLocationDetail).mockResolvedValue(mkDetail() as any);
  vi.mocked(getLists).mockResolvedValue([
    {
      list_id: 'l1', name: 'Alpha list', location_count: 3, commodity: 'Palm oil',
      analyses: ['post2020', 'alerts'], last_run: null, created_at: null,
    },
  ] as any);
});

// ── rendered-DOM driver headers ────────────────────────────────────────────────
/** The assertion under control: which driver categories fail to render localized. */
async function driverHeadersNotLocalized(inst: I18nInstance): Promise<string[]> {
  render(<I18nextProvider i18n={inst}>{postTab}</I18nextProvider>);
  await screen.findByText('Alpha');
  const body = document.body.textContent ?? '';
  const failures = DRIVER_KEYS.filter((key) => !body.includes(tr(`drivers.${key}.label`, LNG)));
  cleanup();
  return failures;
}

describe('negative control — remove ONE driver label from the es catalog', () => {
  it('DEFECT arm is RED and names the category; CONTROL arm is clean', async () => {
    const defect = await driverHeadersNotLocalized(
      instanceOver((c) => { delete c[LNG].common.drivers.hard_commod.label; }),
    );
    // Red first: if this is empty the assertion is reading the catalog, not the DOM, so it is void.
    expect(defect, 'seeded defect did not turn the AC-2 assertion RED').toEqual(['hard_commod']);

    const control = await driverHeadersNotLocalized(intact());
    expect(control, 'the intact catalog must render every category').toEqual([]);
  });

  it('the removed category leaks ENGLISH into the DOM (the shipped-visible defect)', async () => {
    render(
      <I18nextProvider i18n={instanceOver((c) => { delete c[LNG].common.drivers.hard_commod.label; })}>
        {postTab}
      </I18nextProvider>,
    );
    await screen.findByText('Alpha');
    expect(document.body.textContent).toContain(tr('drivers.hard_commod.label', 'en'));
    expect(document.body.textContent).not.toContain(tr('drivers.hard_commod.label', LNG));
  });
});

// ── enum-keyed ordering vs a label sort ─────────────────────────────────────────
/** The rendered driver-column enum-key sequence, recovered from the DOM. */
async function renderedDriverKeySequence(lng: string): Promise<string[]> {
  const { container } = render(
    <I18nextProvider i18n={instanceOver(() => {}, lng)}>{postTab}</I18nextProvider>,
  );
  await screen.findByText('Alpha');
  const labels = DRIVER_KEYS.map((k) => tr(`drivers.${k}.label`, lng));
  const sequence: string[] = [];
  for (const th of Array.from(container.querySelectorAll('th'))) {
    const text = (th.textContent ?? '').trim();
    const idx = labels.findIndex((label) => label && text.includes(label));
    if (idx >= 0) sequence.push(DRIVER_KEYS[idx]);
  }
  cleanup();
  return sequence;
}

describe('negative control — a comparator that sorts on the LOCALIZED LABEL', () => {
  it('DEFECT arm (label sort) diverges across languages; CONTROL arm (enum) does not', async () => {
    // DEFECT arm: the seeded comparator sorts the same 7 keys by localized label.
    const byLabel = (lng: string) =>
      [...DRIVER_KEYS].sort((a, b) =>
        tr(`drivers.${a}.label`, lng).localeCompare(tr(`drivers.${b}.label`, lng), lng),
      );
    // Red first: a label sort must produce a different key sequence in en vs id, so the
    // "enum-key sequence is identical" assertion would fail on it.
    expect(byLabel('en'), 'the seeded label-sort defect is not detectable').not.toEqual(byLabel('id'));

    // CONTROL arm: the real, enum-driven render order is stable across the same pair.
    const en = await renderedDriverKeySequence('en');
    const id = await renderedDriverKeySequence('id');
    expect(en).toEqual([...DRIVER_KEYS]);
    expect(id).toEqual(en);
  });

  it('the numeric shares are byte-identical in en and id (only display strings differ)', async () => {
    const shares = async (lng: string) => {
      const { container } = render(
        <I18nextProvider i18n={instanceOver(() => {}, lng)}>{postTab}</I18nextProvider>,
      );
      await screen.findByText('Alpha');
      const numbers = (container.textContent ?? '').match(/\d+\.\d{2}/g) ?? [];
      cleanup();
      return numbers;
    };
    expect(await shares('id')).toEqual(await shares('en'));
  });
});

// ── analysis-tag badges ──────────────────────────────────────────────────────
async function analysisTagsNotLocalized(inst: I18nInstance): Promise<string[]> {
  render(<I18nextProvider i18n={inst}><MemoryRouter><ListsTable /></MemoryRouter></I18nextProvider>);
  await waitFor(() => expect(document.querySelectorAll('.analysis-badge').length).toBe(2));
  const badges = Array.from(document.querySelectorAll('.analysis-badge')).map(
    (n) => (n.textContent ?? '').trim(),
  );
  const failures = ['post2020', 'alerts'].filter(
    (tag) => !badges.includes(tr(`analysisTags.${tag}`, LNG)),
  );
  cleanup();
  return failures;
}

describe('negative control — remove analysisTags.alerts from the es catalog', () => {
  it('DEFECT arm is RED and names `alerts`; CONTROL arm is clean', async () => {
    const defect = await analysisTagsNotLocalized(
      instanceOver((c) => { delete c[LNG].common.analysisTags.alerts; }),
    );
    expect(defect, 'seeded defect did not turn the AC-7 assertion RED').toEqual(['alerts']);

    const control = await analysisTagsNotLocalized(intact());
    expect(control).toEqual([]);
  });
});

// ── an 8th backend driver key must break the parity check ───────────────────
describe('negative control — an 8th backend driver key / a third analysis tag', () => {
  it('DEFECT arm (widened enum) names the uncovered keys; CONTROL arm (real enum) is clean', () => {
    const real = backendVocabSources();

    // DEFECT arm: exactly what a new backend enum member looks like to this gate.
    const widened = {
      ...real,
      driverKeys: [...real.driverKeys, 'peat_conversion'],
      analysisTags: [...real.analysisTags, 'restoration'],
      statuses: [...real.statuses, 'partial'],
    };
    for (const lng of ['en', 'es', 'pt', 'fr', 'id']) {
      const missing = missingVocabKeys((resources as any)[lng].common, widened);
      expect(missing, `the widened-enum defect is invisible in ${lng}`).toEqual([
        'drivers.peat_conversion.label',
        'drivers.peat_conversion.description',
        'analysisTags.restoration',
        'enums.status.partial',
      ]);
    }

    // CONTROL arm: the real enum set, same function, same catalogs.
    for (const lng of ['en', 'es', 'pt', 'fr', 'id']) {
      expect(missingVocabKeys((resources as any)[lng].common, real)).toEqual([]);
    }
  });

  it('removing one real catalog key is reported by the same function (not just added keys)', () => {
    const real = backendVocabSources();
    const holed = structuredClone(resources) as any;
    delete holed.fr.common.enums.phase.parse;
    expect(missingVocabKeys(holed.fr.common, real)).toEqual(['enums.phase.parse']);
    expect(missingVocabKeys((resources as any).fr.common, real)).toEqual([]);
  });
});

// ── updatability, demonstrated (a catalog edit is the whole change) ───────────
describe('changing one label in one catalog file changes the rendered string', () => {
  it('a catalog-only edit re-renders the new label, with no code change', async () => {
    // Deliberately shares no substring with the shipped label, so the "old wording is
    // gone" assertion below cannot pass by accident.
    const RESEARCH_UPDATE = 'Cultivos perennes revisados';

    render(
      <I18nextProvider i18n={instanceOver((c) => {
        c[LNG].common.drivers.perm_agric.label = RESEARCH_UPDATE;
      })}>
        {postTab}
      </I18nextProvider>,
    );
    await screen.findByText('Alpha');
    expect(document.body.textContent).toContain(RESEARCH_UPDATE);
    // ...and the previous wording is gone from every surface it drove, including the
    // composed dominant-driver line (proof the label is not duplicated in code).
    expect(document.body.textContent).not.toContain(tr('drivers.perm_agric.label', LNG));
    expect(document.body.textContent).toContain(
      tr('drivers.dominant.single', LNG, { label: RESEARCH_UPDATE, pct: 60 }),
    );
    cleanup();
  });
});

// ── the provisional marker is data-driven, not hardcoded ──────────────────────
async function provisionalNoticeShown(inst: I18nInstance, lng: string): Promise<boolean> {
  render(<I18nextProvider i18n={inst}>{drawer}</I18nextProvider>);
  const heading = await screen.findByText(tr('info.driversGroup.title', lng), { exact: false });
  const badge = (heading.closest('h3') as HTMLElement).querySelector('.info-chip-badge');
  fireEvent.click(badge!);
  const shown = (document.querySelector('.info-chip-popover')?.textContent ?? '')
    .includes(tr('drivers.provisionalNotice', lng));
  cleanup();
  return shown;
}

describe('negative control — flip drivers.description.research_validated in ONE locale', () => {
  it('DEFECT arm hides the notice for that locale only; CONTROL arm still shows it', async () => {
    // DEFECT arm: the catalog edit a Research sign-off would make — no code change.
    const flipped = instanceOver((c) => {
      c[LNG].common._meta.controlledVocab['drivers.description'].research_validated = true;
    });
    expect(await provisionalNoticeShown(flipped, LNG), 'the notice survived a validated flag').toBe(false);

    // CONTROL arm: untouched es still shows it …
    expect(await provisionalNoticeShown(intact(), LNG)).toBe(true);
    // … and the flip did NOT leak to another locale.
    const flippedEsOnly = instanceOver((c) => {
      c.es.common._meta.controlledVocab['drivers.description'].research_validated = true;
    }, 'fr');
    expect(await provisionalNoticeShown(flippedEsOnly, 'fr')).toBe(true);
  });

  it('en never shows the notice (no _meta block to be pending)', async () => {
    expect(await provisionalNoticeShown(instanceOver(() => {}, 'en'), 'en')).toBe(false);
  });
});
