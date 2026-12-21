// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PostTab from './PostTab';

// Mock network + leaflet
vi.mock('../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'test-list', rows: [] })),
  postVizTag: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  postVizCancel: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
  postVizRetry: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  getExportUrl: vi.fn(() => ''),
  getMeta: vi.fn(() => Promise.resolve({
    loss_years: [2021, 2022, 2023, 2024, 2025],
    driver_keys: ["perm_agric", "hard_commod", "shift_cult", "logging", "wildfire", "settle_infra", "other_nat"],
    driver_labels: {
      "perm_agric": "Permanent agriculture label",
      "hard_commod": "Hard commodities",
      "shift_cult": "Shifting cultivation",
      "logging": "Logging",
      "wildfire": "Wildfire",
      "settle_infra": "Settlements & infrastructure",
      "other_nat": "Other natural disturbances",
    },
    none_floor_ha: 0.01,
    mixed_threshold: 0.5,
  })),
}));
vi.mock('../lib/prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/prefs')>()),
  getDriversExpanded: vi.fn(() => false),
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

import { getPost2020, getListVizStatus, postVizTag } from '../api/endpoints';
import { getDriversExpanded } from '../lib/prefs';
import type { Post2020Response } from '../types/results';
import MapView from './MapView';
import { MetaProvider } from '../lib/meta';
import i18n from '../lib/i18n';

/**
 * The Order cell also hosts the narrow (hidden above 480px) DETAILS/MAP pair; the order VALUE is its text nodes.
 */
const orderText = (row: Element): string =>
  Array.from(row.querySelectorAll('td')[0].childNodes).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('').trim();

// Factory: creates a minimal row matching Post2020Row shape
const mkRow = (overrides: Record<string, any>) => ({
  location_id: 1,
  name: 'Test Location',
  load_order: 1,
  status: 'ok',
  error: null,
  wire_state: 'Complete',
  centroid_lat: 0,
  centroid_lon: 0,
  total_area_ha: 100,
  sbtn_area_ha: 50,
  jrc_area_ha: 50,
  sbtn_loss_ha: 0,
  jrc_loss_ha: 0,
  sbtn_loss_by_year: { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  jrc_loss_by_year: { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  driver_perm_agric_ha: 0,
  driver_hard_commod_ha: 0,
  driver_shift_cult_ha: 0,
  driver_logging_ha: 0,
  driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0,
  driver_other_nat_ha: 0,
  dominant_driver: 'None detected',
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  sbtn_flag: false,
  jrc_flag: false,
  ...overrides,
});

const makeResponse = (rows: any[], aggregate?: any): Post2020Response => ({
  list_id: 'test-list',
  aggregate: aggregate ?? null,
  rows,
});

const SHARED_LOSS_YEARS = [2021, 2022, 2023, 2024, 2025];
const renderPostTab = (extraProps: Record<string, any> = {}) => render(
  <PostTab
    listId="test-list"
    lossYears={SHARED_LOSS_YEARS}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
    {...extraProps}
  />,
);

describe('PostTab tint', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getDriversExpanded).mockReturnValue(false);
    vi.mocked(MapView).mockImplementation(() => null);
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'test-list', rows: [] } as any);
  });

  it('value-locks and renders shared Order/SBTN/JRC table header localization', async () => {
    expect(i18n.t('table.order', { ns: 'common' })).toBe('Order');
    expect(i18n.t('table.sbtn', { ns: 'common' })).toBe('SBTN');
    expect(i18n.t('table.jrc', { ns: 'common' })).toBe('JRC');

    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'HeaderRow' })]));

    renderPostTab();

    expect(await screen.findByText(i18n.t('table.order', { ns: 'common' }))).toBeTruthy();
    expect(await screen.findByText(i18n.t('table.sbtn', { ns: 'common' }))).toBeTruthy();
    expect(await screen.findByText(i18n.t('table.jrc', { ns: 'common' }))).toBeTruthy();
  });

  it('renders translated table headers in es locale', async () => {
    const prev = i18n.language;
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'Locale Row' })]));

    await i18n.changeLanguage('es');
    try {
      renderPostTab();
      expect(await screen.findByText(i18n.t('table.colLocationName', { ns: 'common', lng: 'es' }))).toBeTruthy();
      expect(screen.getByText(i18n.t('table.colSizeHa', { ns: 'common', lng: 'es' }))).toBeTruthy();
      expect(screen.getByText(i18n.t('table.colDominantDriver', { ns: 'common', lng: 'es' }))).toBeTruthy();
    } finally {
      await i18n.changeLanguage(prev || 'en');
    }
  });

  it('value-locks and renders localized DETAILS/MAP/⬇ Download CSV labels', async () => {
    expect(i18n.t('actions.details', { ns: 'common' })).toBe('DETAILS');
    expect(i18n.t('actions.map', { ns: 'common' })).toBe('MAP');
    expect(i18n.t('actions.downloadCsv', { ns: 'common' })).toBe('⬇ Download CSV');

    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'ActionsRow' })]));

    renderPostTab();

    const detailsButtons = await screen.findAllByRole('button', {
      name: i18n.t('actions.details', { ns: 'common' }),
    });
    expect(detailsButtons.length).toBeGreaterThan(0);

    const mapButtons = screen.getAllByRole('button', {
      name: i18n.t('actions.map', { ns: 'common' }),
    });
    expect(mapButtons.length).toBeGreaterThan(0);

    expect(
      screen.getByRole('button', { name: i18n.t('actions.downloadCsv', { ns: 'common' }) }),
    ).toBeTruthy();
  });

  it.each(['es', 'pt', 'fr', 'id'])('switches action labels when locale changes to %s', async (lng) => {
    const prev = i18n.language;
    const trDetails = i18n.t('actions.details', { ns: 'common', lng });
    const trMap = i18n.t('actions.map', { ns: 'common', lng });
    const trDownload = i18n.t('actions.downloadCsv', { ns: 'common', lng });

    expect(trDetails).not.toBe('DETAILS');
    expect(trMap).not.toBe('MAP');
    expect(trDownload).not.toBe('⬇ Download CSV');

    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'Locale Row' })]));

    await i18n.changeLanguage('en');
    try {
      renderPostTab();

      expect((await screen.findAllByRole('button', { name: 'DETAILS' })).length).toBeGreaterThan(0);
      expect(screen.getByRole('button', { name: '⬇ Download CSV' })).toBeTruthy();

      await i18n.changeLanguage(lng);

      expect((await screen.findAllByRole('button', { name: trDetails })).length).toBeGreaterThan(0);
      expect(screen.getAllByRole('button', { name: trMap }).length).toBeGreaterThan(0);
      expect(screen.getByRole('button', { name: trDownload })).toBeTruthy();
    } finally {
      await i18n.changeLanguage(prev || 'en');
    }
  });

  it('tint affirmative: positive-loss row SBTN/JRC cells carry alerts-cell--present (RED pre-fix: no tint)', async () => {
    const positive = mkRow({
      location_id: 10, name: 'Positive',
      sbtn_loss_ha: 5, jrc_loss_ha: 3,
      sbtn_loss_by_year: { 2021: 2, 2022: 3, 2023: 0, 2024: 0, 2025: 0 },
      jrc_loss_by_year: { 2021: 1, 2022: 2, 2023: 0, 2024: 0, 2025: 0 },
      sbtn_flag: true, jrc_flag: true,
      is_none: false, dominant_driver: 'Commodity-driven deforestation',
    });
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([positive]));

    renderPostTab();
    // Wait for the row to appear
    await screen.findByText('Positive');
    // Find the SBTN cell — it renders "5" in hectares mode
    const positiveRow = screen.getByText('Positive').closest('tr')!;
    const cells = positiveRow.querySelectorAll('td');
    // Cell index: 0=order, 1=name, 2=total_area_ha, 3=SBTN, 4=JRC, 5=dominant_driver, 6=actions
    const sbtnCell = cells[3];
    const jrcCell = cells[4];
    // These cells must carry .alerts-cell--present (value-derived tint)
    expect(sbtnCell.querySelector('.alerts-cell--present')).toBeTruthy();
    expect(jrcCell.querySelector('.alerts-cell--present')).toBeTruthy();
  });

  it('tint neutral: zero-baseline row SBTN/JRC cells have NO alerts-cell--present (regression guard)', async () => {
    const zero = mkRow({
      location_id: 20, name: 'Zero',
      sbtn_loss_ha: 0, jrc_loss_ha: 0,
      status: 'error',
      sbtn_flag: false, jrc_flag: false,
      is_none: true,
    });
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([zero]));

    renderPostTab();
    await screen.findByText('Zero');
    const zeroRow = screen.getByText('Zero').closest('tr')!;
    const cells = zeroRow.querySelectorAll('td');
    // SBTN (cell 3) and JRC (cell 4) must NOT have .alerts-cell--present
    expect(cells[3].querySelector('.alerts-cell--present')).toBeNull();
    expect(cells[4].querySelector('.alerts-cell--present')).toBeNull();
  });

  it('tint aggregate: aggregate row SBTN/JRC cells have no tint (location_id !== -1 guard)', async () => {
    const pos = mkRow({
      location_id: 10, name: 'Pos',
      sbtn_loss_ha: 5, jrc_loss_ha: 3,
      sbtn_loss_by_year: { 2021: 2, 2022: 3, 2023: 0, 2024: 0, 2025: 0 },
      jrc_loss_by_year: { 2021: 1, 2022: 2, 2023: 0, 2024: 0, 2025: 0 },
      sbtn_flag: true, jrc_flag: true,
      is_none: false, dominant_driver: 'Commodity',
    });
    const agg = mkRow({
      location_id: -1, name: 'All locations',
      sbtn_loss_ha: 5, jrc_loss_ha: 3,
      sbtn_flag: true, jrc_flag: true,
      is_none: false, dominant_driver: 'Commodity',
    });
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([pos], agg));

    renderPostTab();
    await screen.findByText('All locations');
    const allLocationsRow = screen.getByText('All locations').closest('tr')!;
    // The aggregate row's cells should NOT have .alerts-cell--present
    // (even though sbtn_loss_ha=5, the location_id=-1 guard prevents tint)
    const tintedInAgg = allLocationsRow.querySelectorAll('.alerts-cell--present');
    expect(tintedInAgg.length).toBe(0);
  });

  it('error-row class is applied but zero-baseline error row has no .alerts-cell--present cells', async () => {
    const errRow = mkRow({
      location_id: 30, name: 'ErrorZone',
      sbtn_loss_ha: 0, jrc_loss_ha: 0,
      status: 'error',
      sbtn_flag: false, jrc_flag: false,
      is_none: true,
    });
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([errRow]));

    renderPostTab();
    await screen.findByText('ErrorZone');
    // The error row should carry error-row class
    const row = screen.getByText('ErrorZone').closest('tr')!;
    expect(row.classList.contains('error-row')).toBe(true);
    // But NO cell inside should be red-tinted (all values are zero)
    const tintedCells = row.querySelectorAll('.alerts-cell--present');
    expect(tintedCells.length).toBe(0);
  });

  it('renders wire state labels (not metrics/dash) for non-Complete rows even with empty loss-year selection', async () => {
    const processingRow = mkRow({
      location_id: 31,
      name: 'Processing Row',
      wire_state: 'Processing',
      total_area_ha: null,
      sbtn_loss_ha: null,
      jrc_loss_ha: null,
    });
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([processingRow]));

    renderPostTab({ lossYears: [] });
    await screen.findByText('Processing Row');

    const row = screen.getByText('Processing Row').closest('tr')!;
    const cells = row.querySelectorAll('td');
    expect(cells[2].textContent).toContain('Processing…');
    expect(cells[3].textContent).toContain('Processing…');
    expect(cells[4].textContent).toContain('Processing…');
  });

  it('renders withheld aggregate marker exactly once in first analysis metric column', async () => {
    const dataRow = mkRow({ location_id: 32, name: 'Complete Row' });
    const aggregate = mkRow({
      location_id: -1,
      name: 'All locations',
      total_area_ha: null,
      sbtn_loss_ha: null,
      jrc_loss_ha: null,
    });
    vi.mocked(getPost2020).mockResolvedValue({
      list_id: 'test-list',
      rows: [dataRow],
      aggregate,
      pending: 3,
      total: 8,
    } as any);

    renderPostTab();
    expect(await screen.findByText('3 of 8 pending')).toBeTruthy();
    expect(screen.getAllByText('3 of 8 pending').length).toBe(1);

    const aggRow = screen.getByText('All locations').closest('tr')!;
    const cells = aggRow.querySelectorAll('td');
    expect(cells[3].textContent?.trim()).toBe('3 of 8 pending');
    expect(cells[4].textContent?.trim()).toBe('');
  });

  it('renders the SERVER dominant_driver string verbatim (no client override)', async () => {
    const tieRow = mkRow({
      location_id: 11, name: 'TieLocation',
      dominant_driver: 'Mixed (tie)',
      is_tie: true,
      is_none: false,
    });
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([tieRow]));

    render(
      <MetaProvider>
        <PostTab
          listId="test-list"
          lossYears={SHARED_LOSS_YEARS}
          onLossYearsChange={() => {}}
          alertRange={null}
          onAlertRangeChange={() => {}}
        />
      </MetaProvider>
    );

    // Wait for the row to appear
    await screen.findByText('TieLocation');
    // Ensure dominant driver is indeed rendered verbatim as "Mixed (tie)"
    expect(screen.getByText('Mixed (tie)')).toBeTruthy();
  });

  it('renders Order column values from load_order (not location_id)', async () => {
    const rowA = mkRow({ location_id: 701, load_order: 12, name: 'Alpha' });
    const rowB = mkRow({ location_id: 702, load_order: 4, name: 'Beta' });
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([rowA, rowB]));

    renderPostTab();

    expect(await screen.findByText('Order')).toBeTruthy();
    expect(screen.queryByText('Location ID')).toBeNull();

    const alphaRow = screen.getByText('Alpha').closest('tr')!;
    const betaRow = screen.getByText('Beta').closest('tr')!;
    expect(orderText(alphaRow)).toBe('13');
    expect(orderText(betaRow)).toBe('5');

    // Shipped composition, wide: the pair sits in the trailing actions-tagged column; no narrow pair in the DOM
    const wideTd = alphaRow.querySelector('.row-actions--wide')!.closest('td')!;
    expect(wideTd.classList.contains('data-cell--actions')).toBe(true);
    expect(wideTd).toBe(Array.from(alphaRow.querySelectorAll('td')).at(-1));
    expect(alphaRow.querySelector('.row-actions--narrow')).toBeNull();
  });

  it('at a narrow viewport the DETAILS/MAP pair renders stacked inside the Order cell and the trailing column carries no pair', async () => {
    const original = window.matchMedia;
    const listeners = new Set<() => void>();
    const mql = {
      matches: true,
      media: '(max-width: 480px)',
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    (window as any).matchMedia = vi.fn((q: string) => ({ ...mql, matches: q === '(max-width: 480px)' }));
    localStorage.clear();
    try {
      const rowA = mkRow({ location_id: 701, load_order: 12, name: 'Alpha' });
      vi.mocked(getPost2020).mockResolvedValue(makeResponse([rowA]));
      renderPostTab();
      const tr = (await screen.findByText('Alpha')).closest('tr')!;
      const tds = Array.from(tr.querySelectorAll('td'));
      const narrow = tr.querySelector('.row-actions--narrow')!;
      expect(narrow, 'the narrow pair is rendered').not.toBeNull();
      expect(narrow.closest('td')).toBe(tds[0]);
      expect(Array.from(narrow.querySelectorAll('button')).map((b) => b.textContent)).toEqual([
        i18n.t('actions.details', { ns: 'common' }),
        i18n.t('actions.map', { ns: 'common' }),
      ]);
      expect(orderText(tr), 'the order value is still the cell text').toBe('13');
      expect(tr.querySelector('.row-actions--wide'), 'no wide pair in the DOM').toBeNull();
      expect(tds.at(-1)!.classList.contains('data-cell--actions'), 'the trailing column is still tagged for CSS to hide').toBe(true);
      // the narrow MAP is wired to the same handler: it opens the map for this row
      fireEvent.click(within(narrow as HTMLElement).getByText(i18n.t('actions.map', { ns: 'common' })));
      await waitFor(() => expect(vi.mocked(MapView).mock.calls.some((c: any) => c[0]?.isOpen === true && c[0]?.location?.name === 'Alpha')).toBe(true));
    } finally {
      (window as any).matchMedia = original;
    }
  });

  it('clicking Order header sorts rows by load_order asc then desc via real PostTab/DataTable path', async () => {
    const rowA = mkRow({ location_id: 801, load_order: 3, name: 'Gamma' });
    const rowB = mkRow({ location_id: 802, load_order: 1, name: 'Alpha' });
    const rowC = mkRow({ location_id: 803, load_order: 2, name: 'Beta' });
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([rowA, rowB, rowC]));

    renderPostTab();
    await screen.findByText('Gamma');

    const getNameOrder = () =>
      Array.from(document.querySelectorAll('tbody tr.data-row')).map((tr) =>
        tr.querySelectorAll('td')[1].textContent?.trim(),
      );

    expect(getNameOrder()).toEqual(['Gamma', 'Alpha', 'Beta']);

    fireEvent.click(screen.getByText('Order'));
    expect(getNameOrder()).toEqual(['Gamma', 'Beta', 'Alpha']);

    fireEvent.click(screen.getByText('Order'));
    expect(getNameOrder()).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('shows Order info popover with approved load_order vs Location ID copy', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'InfoRow' })]));

    renderPostTab();
    await screen.findByText('InfoRow');

    fireEvent.click(screen.getByRole('button', { name: 'Order' }));

    expect(screen.getByText(/sequence locations were loaded/i)).toBeTruthy();
    expect(screen.getByText(/Location ID/i)).toBeTruthy();
    expect(screen.getByText(/user-assigned/i)).toBeTruthy();
  });

  it('renders em-dash Order cell for aggregate All locations row', async () => {
    const row = mkRow({ location_id: 901, load_order: 5, name: 'One' });
    const agg = mkRow({ location_id: -1, load_order: null, name: 'All locations' });
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([row], agg));

    renderPostTab();
    await screen.findByText('All locations');

    const aggregateRow = screen.getByText('All locations').closest('tr')!;
    expect(aggregateRow.querySelectorAll('td')[0].textContent?.trim()).toBe('—');
  });

  it('applies value-cell to plain+tinted+aggregate SBTN/JRC value divs across all format toggles', async () => {
    const plainRow = mkRow({
      location_id: 101,
      name: 'PlainRow',
      sbtn_loss_ha: 0,
      jrc_loss_ha: 0,
      sbtn_loss_by_year: { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
      jrc_loss_by_year: { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
      sbtn_flag: false,
      jrc_flag: false,
      is_none: true,
    });
    const tintedRow = mkRow({
      location_id: 102,
      name: 'TintedRow',
      sbtn_loss_ha: 5,
      jrc_loss_ha: 3,
      sbtn_loss_by_year: { 2021: 2, 2022: 3, 2023: 0, 2024: 0, 2025: 0 },
      jrc_loss_by_year: { 2021: 1, 2022: 2, 2023: 0, 2024: 0, 2025: 0 },
      sbtn_flag: true,
      jrc_flag: true,
      is_none: false,
      dominant_driver: 'Commodity-driven deforestation',
    });
    const aggregateRow = mkRow({
      location_id: -1,
      name: 'All locations',
      load_order: null,
      sbtn_loss_ha: 5,
      jrc_loss_ha: 3,
      sbtn_flag: true,
      jrc_flag: true,
      is_none: false,
    });

    vi.mocked(getPost2020).mockResolvedValue(makeResponse([plainRow, tintedRow], aggregateRow));

    renderPostTab();
    await screen.findByText('TintedRow');

    for (const fmtName of [/hectares/i, /% of location/i]) {
      const formatButton = screen
        .getAllByRole('button', { name: fmtName })
        .find((el) => el.classList.contains('toggle-button'));
      expect(formatButton).toBeTruthy();
      fireEvent.click(formatButton!);

      const plain = screen.getByText('PlainRow').closest('tr')!;
      const tinted = screen.getByText('TintedRow').closest('tr')!;
      const aggregate = screen.getByText('All locations').closest('tr')!;

      const plainSbtn = plain.querySelectorAll('td')[3].querySelector('div')!;
      const plainJrc = plain.querySelectorAll('td')[4].querySelector('div')!;
      const tintedSbtn = tinted.querySelectorAll('td')[3].querySelector('div')!;
      const tintedJrc = tinted.querySelectorAll('td')[4].querySelector('div')!;
      const aggregateSbtn = aggregate.querySelectorAll('td')[3].querySelector('div')!;
      const aggregateJrc = aggregate.querySelectorAll('td')[4].querySelector('div')!;

      expect(plainSbtn.classList.contains('value-cell')).toBe(true);
      expect(plainSbtn.classList.contains('alerts-cell--present')).toBe(false);
      expect(plainSbtn.className.trim()).toBe('value-cell');

      expect(plainJrc.classList.contains('value-cell')).toBe(true);
      expect(plainJrc.classList.contains('alerts-cell--present')).toBe(false);
      expect(plainJrc.className.trim()).toBe('value-cell');

      expect(tintedSbtn.classList.contains('value-cell')).toBe(true);
      expect(tintedSbtn.classList.contains('alerts-cell--present')).toBe(true);

      expect(tintedJrc.classList.contains('value-cell')).toBe(true);
      expect(tintedJrc.classList.contains('alerts-cell--present')).toBe(true);

      expect(aggregateSbtn.classList.contains('value-cell')).toBe(true);
      expect(aggregateSbtn.classList.contains('alerts-cell--present')).toBe(false);

      expect(aggregateJrc.classList.contains('value-cell')).toBe(true);
      expect(aggregateJrc.classList.contains('alerts-cell--present')).toBe(false);
    }
  });

  it('keeps per-row MAP button and opens MapView modal from row action', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'MapRow' })]));

    renderPostTab();
    await screen.findByText('MapRow');

    const mapRow = screen.getByText('MapRow').closest('tr')!;
    const mapButton = within(mapRow).getByRole('button', { name: /^map$/i });
    expect(mapButton).toBeTruthy();

    fireEvent.click(mapButton);

    const lastCallProps = vi.mocked(MapView).mock.calls.at(-1)?.[0];
    expect(lastCallProps).toEqual(expect.objectContaining({ isOpen: true }));
  });

  it('PostTab main-map context arrives at MapView with surface === "location"', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'MapRow' })]));

    renderPostTab();
    await screen.findByText('MapRow');

    const mapRow = screen.getByText('MapRow').closest('tr')!;
    const mapButton = within(mapRow).getByRole('button', { name: /^map$/i });
    expect(mapButton).toBeTruthy();

    fireEvent.click(mapButton);

    const lastCallProps = vi.mocked(MapView).mock.calls.at(-1)?.[0];
    expect(lastCallProps).toBeDefined();
    expect(lastCallProps!.surface).toBe('location');
  });

  it('removes PostTab toolbar View Map button', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'MapRow' })]));

    renderPostTab();
    await screen.findByText('MapRow');

    expect(screen.queryByRole('button', { name: /view map/i })).toBeNull();
  });

  it('PostTab toolbar has no View Map button', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'ToolbarRow' })]));

    renderPostTab();
    await screen.findByText('ToolbarRow');

    expect(screen.queryByRole('button', { name: /view map/i })).toBeNull();
  });
});

describe('PostTab toolbar control order', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getDriversExpanded).mockReturnValue(false);
    vi.mocked(MapView).mockImplementation(() => null);
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'test-list', rows: [] } as any);
  });

  it('renders FormatToggle before LossYearsSelector in the toolbar (metrics → time-filter → download)', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'OrderRow' })]));

    const { container } = renderPostTab();

    // Wait for load so the toolbar is present.
    await screen.findByRole('button', { name: i18n.t('actions.downloadCsv', { ns: 'common' }) });

    const toolbar = container.querySelector('.toolbar');
    expect(toolbar).toBeTruthy();

    const formatToggle = toolbar!.querySelector('.format-toggle');
    const lossYears = toolbar!.querySelector('.loss-years-selector-container');
    expect(formatToggle).toBeTruthy();
    expect(lossYears).toBeTruthy();

    // FormatToggle must precede LossYearsSelector in DOM (source) order.
    const relation = formatToggle!.compareDocumentPosition(lossYears!);
    expect(relation & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Download CSV button is the last interactive control in the toolbar.
    const downloadBtn = toolbar!.querySelector('.download-button');
    expect(downloadBtn).toBeTruthy();
    expect(lossYears!.compareDocumentPosition(downloadBtn!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('failing-negative-control: order assertion is real (LossYears-before-Format would FAIL)', async () => {
    // This proves the order test is not tautological: if the DOM had the OLD order
    // (LossYearsSelector before FormatToggle), the FOLLOWING check would be falsy.
    // We assert the inverse relation is NOT present in the shipped order.
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([mkRow({ name: 'NegRow' })]));

    const { container } = renderPostTab();
    await screen.findByRole('button', { name: i18n.t('actions.downloadCsv', { ns: 'common' }) });

    const toolbar = container.querySelector('.toolbar')!;
    const formatToggle = toolbar.querySelector('.format-toggle')!;
    const lossYears = toolbar.querySelector('.loss-years-selector-container')!;

    // In the CORRECT (shipped) order, LossYears does NOT precede FormatToggle.
    const lossPrecedesFormat = lossYears.compareDocumentPosition(formatToggle) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(lossPrecedesFormat).toBeFalsy();
  });
});

describe('PostTab viz status column', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getDriversExpanded).mockReturnValue(false);
    vi.mocked(MapView).mockImplementation(() => null);
  });

  it('the visualization column header and status render', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([
      mkRow({ location_id: 11, load_order: 0, name: 'Idle Row' }),
    ]));
    vi.mocked(getListVizStatus).mockResolvedValue({
      list_id: 'test-list',
      rows: [
        { location_id: 11, viz_status: 'Idle', sort_rank: 2 },
      ],
    } as any);

    renderPostTab();

    expect(await screen.findByRole('columnheader', {
      name: new RegExp(i18n.t('table.colVisualization', { ns: 'common' }), 'i'),
    })).toBeTruthy();
    expect(await screen.findByText(i18n.t('viz.status.idle', { ns: 'common' }))).toBeTruthy();
  });

  it('the default sort puts action-needed rows first (RED against the former load_order order)', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([
      mkRow({ location_id: 101, load_order: 0, name: 'Complete First' }),
      mkRow({ location_id: 102, load_order: 1, name: 'Failed Second' }),
    ]));
    vi.mocked(getListVizStatus).mockResolvedValue({
      list_id: 'test-list',
      rows: [
        { location_id: 101, viz_status: 'Complete', sort_rank: 5 },
        { location_id: 102, viz_status: 'Failed', sort_rank: 0 },
      ],
    } as any);

    renderPostTab();
    await screen.findByText('Complete First');

    const nameOrder = Array.from(document.querySelectorAll('tbody tr.data-row')).map((tr) =>
      tr.querySelectorAll('td')[1].textContent?.trim(),
    );

    expect(nameOrder[0]).toBe('Failed Second');
    expect(nameOrder).not.toEqual(['Complete First', 'Failed Second']);
  });

  it('clicking the sorted visualization header reverses the row order', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([
      mkRow({ location_id: 201, load_order: 0, name: 'Ready A' }),
      mkRow({ location_id: 202, load_order: 1, name: 'Action B' }),
    ]));
    vi.mocked(getListVizStatus).mockResolvedValue({
      list_id: 'test-list',
      rows: [
        { location_id: 201, viz_status: 'Complete', sort_rank: 5 },
        { location_id: 202, viz_status: 'Idle', sort_rank: 2 },
      ],
    } as any);

    renderPostTab();
    await screen.findByText('Ready A');

    const getNameOrder = () =>
      Array.from(document.querySelectorAll('tbody tr.data-row')).map((tr) =>
        tr.querySelectorAll('td')[1].textContent?.trim(),
      );

    expect(getNameOrder()).toEqual(['Action B', 'Ready A']);

    const vizSortHeader = document.querySelector('th[aria-sort="ascending"]') as HTMLElement;
    expect(vizSortHeader).toBeTruthy();
    fireEvent.click(vizSortHeader);
    expect(getNameOrder()).toEqual(['Ready A', 'Action B']);
  });

  it('clicking the tag button posts the tag and swaps in the cancel button', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([
      mkRow({ location_id: 301, load_order: 0, name: 'Tag Me' }),
    ]));
    vi.mocked(getListVizStatus).mockResolvedValue({
      list_id: 'test-list',
      rows: [
        { location_id: 301, viz_status: 'Idle', sort_rank: 2 },
      ],
    } as any);
    vi.mocked(postVizTag).mockResolvedValue({
      ok: true,
      viz_status: 'Requested',
      sort_rank: 3,
    } as any);

    renderPostTab();
    await screen.findByText('Tag Me');
    const tagButton = document.querySelector('button[data-viz-action="tag"]') as HTMLButtonElement;
    expect(tagButton).toBeTruthy();
    fireEvent.click(tagButton);

    expect(postVizTag).toHaveBeenCalledWith('test-list', 301);
    await waitFor(() => {
      expect(document.querySelector('button[data-viz-action="cancel"]')).toBeTruthy();
    });
  });

  it('the aggregate row shows a dash and no visualization action', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse(
      [mkRow({ location_id: 401, load_order: 0, name: 'Row A' })],
      mkRow({ location_id: -1, load_order: -1, name: 'All locations' }),
    ));
    vi.mocked(getListVizStatus).mockResolvedValue({
      list_id: 'test-list',
      rows: [{ location_id: 401, viz_status: 'Idle', sort_rank: 2 }],
    } as any);

    renderPostTab();
    await screen.findByText('Row A');
    const tr = document.querySelector('tr.aggregate-row') as HTMLTableRowElement;
    expect(tr).toBeTruthy();
    expect(within(tr).queryAllByText('—').length).toBeGreaterThan(0);
    expect(tr.querySelector('[data-viz-action]')).toBeNull();
  });

  it('a visualization status load error shows a hint and keeps the rows', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([
      mkRow({ location_id: 501, load_order: 0, name: 'Fallback Row' }),
    ]));
    vi.mocked(getListVizStatus).mockRejectedValue(new Error('viz down'));

    renderPostTab();

    expect(await screen.findByText(i18n.t('viz.loadError', { ns: 'common' }))).toBeTruthy();
    expect(await screen.findByText('Fallback Row')).toBeTruthy();
  });
});
