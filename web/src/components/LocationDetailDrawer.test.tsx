// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import LocationDetailDrawer from './LocationDetailDrawer';

vi.mock('../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));

import { getLocationDetail } from '../api/endpoints';

const baseDetail = {
  location_id: 10,
  name: 'Loc 10',
  total_area_ha: 100,
  centroid_lat: null,
  centroid_lon: null,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  loss_by_year_sbtn: { 2021: 1.25, 2022: 2.75 },
  loss_by_year_jrc: { 2021: 2.5, 2022: 1.5 },
  drivers: {},
  alert_area_ha: 12,
  sbtn_alert_area_ha: 8,
  jrc_alert_area_ha: 4,
  window_start: '2025-01-01',
  window_end: '2025-12-31',
  dominant_driver: 'None detected',
  is_tie: false,
};

const compact = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();

describe('LocationDetailDrawer full-period summary', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('renders a named close button and preserves close behavior', () => {
    vi.mocked(getLocationDetail).mockResolvedValue(baseDetail as any);
    const onClose = vi.fn();

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: i18n.t('actions.close', { ns: 'common' }) }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('marks the drawer overlay as a named modal dialog', () => {
    vi.mocked(getLocationDetail).mockResolvedValue(baseDetail as any);

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: i18n.t('drawer.title', { ns: 'lists' }) });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('location-drawer-title');
  });

  it('renders full-period SBTN/JRC totals with stable testids', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...baseDetail,
      alert_area_ha: 0,
      sbtn_alert_area_ha: 0,
      jrc_alert_area_ha: 0,
      window_start: null,
      window_end: null,
    } as any);

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
      />,
    );

    const sbtn = await screen.findByTestId('loss-fullperiod-sbtn');
    const jrc = await screen.findByTestId('loss-fullperiod-jrc');

    expect(sbtn.textContent).toContain('4.00');
    expect(sbtn.textContent).toContain('(4%)');

    expect(jrc.textContent).toContain('4.00');
    expect(jrc.textContent).toContain('(4%)');
  });

  it('failing-negative-control: full-period testids exist and zero totals render safely', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...baseDetail,
      location_id: 11,
      name: 'Loc 11',
      total_area_ha: 0,
      loss_by_year_sbtn: { 2021: 0, 2022: 0 },
      loss_by_year_jrc: { 2021: 0, 2022: 0 },
      alert_area_ha: 0,
      sbtn_alert_area_ha: 0,
      jrc_alert_area_ha: 0,
      window_start: null,
      window_end: null,
    } as any);

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={11}
        isOpen={true}
        onClose={() => {}}
      />,
    );

    const sbtn = await screen.findByTestId('loss-fullperiod-sbtn');
    const jrc = await screen.findByTestId('loss-fullperiod-jrc');

    expect(sbtn.textContent).toContain('0.00');
    expect(jrc.textContent).toContain('0.00');
  });

  it('blanks full-period cells for null loss series on Complete details', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...baseDetail,
      post2020_wire_state: 'Complete',
      loss_by_year_sbtn: null,
      loss_by_year_jrc: { 2021: 2, 2022: 1 },
    } as any);

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
      />,
    );

    const sbtn = await screen.findByTestId('loss-fullperiod-sbtn');
    const jrc = await screen.findByTestId('loss-fullperiod-jrc');
    expect(compact(sbtn.textContent)).toBe('');
    expect(compact(jrc.textContent)).toContain('3.00');
  });

  it('shows percent of total area on the All Alerts row', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(baseDetail as any);

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
        analyses={['alerts']}
      />,
    );

    const allAlertsLabel = await screen.findByText('All Alerts');
    const row = allAlertsLabel.closest('.alerts-hbar-row');
    expect(row).toBeTruthy();

    const valueCell = within(row as HTMLElement).getByText((_, node) =>
      node?.classList?.contains('alerts-hbar-value') ?? false,
    );
    expect(compact(valueCell.textContent)).toContain('12.00 ha (12%)');
  });

  it('suppresses stale detail body and stale export offer during location switch', async () => {
    let resolveSecond!: (value: any) => void;
    const second = new Promise<any>((resolve) => {
      resolveSecond = resolve;
    });

    vi.mocked(getLocationDetail)
      .mockResolvedValueOnce(baseDetail as any)
      .mockReturnValueOnce(second as any);

    const { rerender } = render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
        analyses={['alerts']}
      />,
    );

    await screen.findByText('Loc 10');
    expect(screen.getByRole('button', { name: i18n.t('actions.downloadCsv', { ns: 'common' }) })).toBeTruthy();

    rerender(
      <LocationDetailDrawer
        listId="list-1"
        locationId={11}
        isOpen={true}
        onClose={() => {}}
        analyses={['alerts']}
      />,
    );

    expect(await screen.findByText(i18n.t('state.loading', { ns: 'common' }))).toBeTruthy();
    expect(screen.queryByText('Loc 10')).toBeNull();
    expect(screen.queryByRole('button', { name: i18n.t('actions.downloadCsv', { ns: 'common' }) })).toBeNull();

    resolveSecond({ ...baseDetail, location_id: 11, name: 'Loc 11' });
    await screen.findByText('Loc 11');
  });

  it('keeps export offer on current non-Complete detail and renders state labels', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...baseDetail,
      post2020_wire_state: 'Processing',
      alerts_wire_state: 'Failed',
      total_area_ha: null,
      loss_by_year_sbtn: null,
      loss_by_year_jrc: null,
      drivers: null,
    } as any);

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
        analyses={['alerts']}
      />,
    );

    const csvButton = await screen.findByRole('button', { name: i18n.t('actions.downloadCsv', { ns: 'common' }) });
    // The offer stays on screen on a non-Complete detail, but disabled.
    expect((csvButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText('Processing…').length).toBeGreaterThan(0);
    // The header explanation names the FIRST unfinished IN-SCOPE analysis
    // (`analyses={['alerts']}` here), so 'Failed' appears twice: in the header strip
    // and in the alerts body section. Both are the same label; assert it is rendered.
    expect(screen.getAllByText('Failed').length).toBeGreaterThan(0);
  });

  it('shows (—) when total area is zero on the All Alerts row', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...baseDetail,
      total_area_ha: 0,
      alert_area_ha: 5,
      sbtn_alert_area_ha: 2,
      jrc_alert_area_ha: 3,
    } as any);

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
        analyses={['alerts']}
      />,
    );

    const allAlertsLabel = await screen.findByText('All Alerts');
    const row = allAlertsLabel.closest('.alerts-hbar-row');
    expect(row).toBeTruthy();

    const valueCell = within(row as HTMLElement).getByText((_, node) =>
      node?.classList?.contains('alerts-hbar-value') ?? false,
    );
    expect(compact(valueCell.textContent)).toContain('5.00 ha (—)');
  });

  it('drawer catalog values are byte-identical to source', () => {
    expect(i18n.t('drawer.title', { ns: 'lists' })).toBe('Location Details');
    expect(i18n.t('drawer.notesPlaceholder', { ns: 'lists' })).toBe('Add a note about this location…');
    expect(i18n.t('drawer.lossTitle', { ns: 'lists' })).toBe('Post-2020 Forest Loss');
    expect(i18n.t('drawer.lossEmpty', { ns: 'lists' })).toBe('No post-2020 loss recorded.');
    expect(i18n.t('drawer.lossAriaLabel', { ns: 'lists' })).toBe('Post-2020 forest loss by year, SBTN and JRC forest basemaps');
    expect(i18n.t('drawer.legendSbtn', { ns: 'lists' })).toBe('SBTN');
    expect(i18n.t('drawer.legendJrc', { ns: 'lists' })).toBe('JRC');
    expect(i18n.t('drawer.gridColBasemap', { ns: 'lists' })).toBe('Forest Basemap');
    expect(i18n.t('drawer.gridColAllYears', { ns: 'lists' })).toBe('All years');
    expect(i18n.t('drawer.sbtnLossInHa', { ns: 'lists' })).toBe('SBTN Loss in ha');
    expect(i18n.t('drawer.jrcLossInHa', { ns: 'lists' })).toBe('JRC Loss in ha');
    expect(i18n.t('drawer.alertsTitle', { ns: 'lists' })).toBe('Recent Disturbance Alerts');
    expect(i18n.t('drawer.driversEmpty', { ns: 'lists' })).toBe('No driver attribution available.');
    expect(i18n.t('drawer.driversAriaLabel', { ns: 'lists' })).toBe('Drivers of tree cover loss, share by class');
    expect(i18n.t('drawer.dominantDriver', { ns: 'lists' })).toBe('Dominant driver:');
    expect(i18n.t('actions.downloadCsv', { ns: 'common' })).toBe('⬇ Download CSV');
    expect(i18n.t('drawer.totalArea', { ns: 'lists' })).toBe('Total area:');
    expect(i18n.t('drawer.nameLabel', { ns: 'lists' })).toBe('Name');
    expect(i18n.t('drawer.notesLabel', { ns: 'lists' })).toBe('Notes');
    expect(i18n.t('drawer.saving', { ns: 'lists' })).toBe('Saving…');
    expect(i18n.t('drawer.save', { ns: 'lists' })).toBe('Save');
    expect(i18n.t('drawer.noneDetected', { ns: 'lists' })).toBe('None detected');
    expect(i18n.t('drawer.alertsWindow', { ns: 'lists' })).toBe('Alerts window:');
    expect(i18n.t('drawer.driverGroup.temporary', { ns: 'lists' })).toBe('Drivers of temporary disturbances');
    expect(i18n.t('drawer.driverGroup.deforestation', { ns: 'lists' })).toBe('Drivers of deforestation');
    expect(i18n.t('drawer.driversIndicativeCaption', { ns: 'lists' })).toBe(
      "Indicative breakdown of what drove tree cover loss near each location over 2001–2025, from a ~1 km-resolution global attribution map. These values characterize the area's historical loss context — they are not limited to post-2020 loss and are not measured against either forest basemap. For small locations, treat as indicative only.",
    );
  });

  it.each(['es', 'pt', 'fr', 'id'] as const)('drawer keys differ from EN for %s', (lng) => {
    for (const key of ['drawer.driversIndicativeCaption'] as const) {
      expect(i18n.t(key, { ns: 'lists', lng })).not.toBe(
        i18n.t(key, { ns: 'lists', lng: 'en' }),
      );
    }
  });

  it.each(['es', 'pt', 'fr', 'id'] as const)('MT caption preserves protected tokens for %s', (lng) => {
    const v = i18n.t('drawer.driversIndicativeCaption', { ns: 'lists', lng });
    expect(v).toContain('2020');
    expect(v).toContain('~1 km');
    expect(v).toContain('—');
    expect(v).toContain('2001–2025');
  });

  it('renders localized Download button in DOM via es i18n provider instance', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(baseDetail as any);
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    render(
      <I18nextProvider i18n={esI18n}>
        <LocationDetailDrawer
          listId="list-1"
          locationId={10}
          isOpen={true}
          onClose={() => {}}
        />
      </I18nextProvider>,
    );

    expect(
      await screen.findByRole('button', {
        name: i18n.t('actions.downloadCsv', { ns: 'common', lng: 'es' }),
      }),
    ).toBeTruthy();
  });

  it('renders translated drawer chrome in es locale', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...baseDetail,
      alert_area_ha: 0,
      sbtn_alert_area_ha: 0,
      jrc_alert_area_ha: 0,
    } as any);

    const esI18n = i18n.cloneInstance({ lng: 'es' });
    render(
      <I18nextProvider i18n={esI18n}>
        <LocationDetailDrawer
          listId="list-1"
          locationId={10}
          isOpen={true}
          onClose={() => {}}
          analyses={['alerts']}
        />
      </I18nextProvider>,
    );

    expect(await screen.findByText(i18n.t('drawer.totalArea', { ns: 'lists', lng: 'es' }), { exact: false })).toBeTruthy();
    expect(screen.getByText(i18n.t('drawer.alertsWindow', { ns: 'lists', lng: 'es' }), { exact: false })).toBeTruthy();
    // The dominant-driver line is composed in the frontend and localizes to the same
    // Spanish string as the alerts none-detected label, so both nodes match here.
    expect(screen.getAllByText(i18n.t('drawer.noneDetected', { ns: 'lists', lng: 'es' }), { exact: false }).length)
      .toBeGreaterThan(0);
    expect(screen.getByText(i18n.t('info.driversGroup.title', { ns: 'common', lng: 'es' }), { exact: false })).toBeTruthy();
  });

  // Behaviour-preservation control for the driver-group headings:
  // proves deleting DriverGroup.title was a pure de-duplication.
  it('driver-group legend headings render the es catalog values, never the English ones', async () => {
    // The grouped legend only renders when there is driver attribution;
    // `baseDetail.drivers` is empty, so supply a populated set.
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...baseDetail,
      drivers: {
        perm_agric: 7,
        hard_commod: 6,
        shift_cult: 5,
        logging: 4,
        wildfire: 3,
        settle_infra: 2,
        other_nat: 1,
      },
    } as any);
    localStorage.setItem('lucanalytics.driversExpanded', 'true');

    const esI18n = i18n.cloneInstance({ lng: 'es' });
    render(
      <I18nextProvider i18n={esI18n}>
        <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} analyses={[]} />
      </I18nextProvider>,
    );

    for (const key of ['drawer.driverGroup.temporary', 'drawer.driverGroup.deforestation'] as const) {
      const es = i18n.t(key, { ns: 'lists', lng: 'es' });
      const en = i18n.t(key, { ns: 'lists', lng: 'en' });
      expect(es).not.toBe(en);
      expect(await screen.findByText(es, { exact: false })).toBeTruthy();
      expect(screen.queryByText(en, { exact: false })).toBeNull();
    }

    localStorage.removeItem('lucanalytics.driversExpanded');
  });
});
