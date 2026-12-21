// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AlertsTab from './AlertsTab';
import i18n from '../lib/i18n';

/**
 * The Order cell also hosts the narrow (hidden above 480px) DETAILS/MAP pair; the order VALUE is its text nodes.
 */
const orderText = (row: Element): string =>
  Array.from(row.querySelectorAll('td')[0].childNodes).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('').trim();

vi.mock('../api/endpoints', () => ({
  getAlerts: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'list-1', rows: [] })),
  postVizTag: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  postVizCancel: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
  postVizRetry: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

import { downloadCsv, exportErrorMessage, getAlerts, getListVizStatus, postVizTag } from '../api/endpoints';
import { ApiError } from '../api/client';
import MapView from './MapView';

const SHARED_LOSS_YEARS = [2021, 2022];
const WINDOW_FIXTURE = {
  start_date: '2024-01-01',
  start_mode: 'auto',
  end_date: '2024-06-30',
  end_mode: 'auto',
  floor: '2024-01-01',
  stamp: '2024-06-30',
};

const renderAlertsTab = (extraProps: Record<string, any> = {}) => render(
  <AlertsTab
    listId="list-1"
    lossYears={SHARED_LOSS_YEARS}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
    {...extraProps}
  />,
);

describe('AlertsTab', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-1', rows: [] } as any);
  });

  it('value-locks and renders the shared Order header localization', async () => {
    expect(i18n.t('table.order', { ns: 'common' })).toBe('Order');

    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 42,
          name: 'Order Header Row',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 1,
          sbtn_alert_area_ha: 1,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
      ],
    } as any);

    renderAlertsTab();

    expect(await screen.findByText(i18n.t('table.order', { ns: 'common' }))).toBeTruthy();
  });

  it('value-locks and renders localized DETAILS/MAP/⬇ Download CSV labels', async () => {
    expect(i18n.t('actions.details', { ns: 'common' })).toBe('DETAILS');
    expect(i18n.t('actions.map', { ns: 'common' })).toBe('MAP');
    expect(i18n.t('actions.downloadCsv', { ns: 'common' })).toBe('⬇ Download CSV');

    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 501,
          name: 'Action Row',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 1,
          sbtn_alert_area_ha: 1,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
      ],
    } as any);

    renderAlertsTab();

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

    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 777,
          name: 'Locale Row',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 1,
          sbtn_alert_area_ha: 1,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
      ],
    } as any);

    await i18n.changeLanguage('en');
    try {
      renderAlertsTab();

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

  it('renders translated headers in es locale', async () => {
    const prev = i18n.language;
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 42,
          name: 'Fila',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 1,
          sbtn_alert_area_ha: 1,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
      ],
    } as any);

    await i18n.changeLanguage('es');
    try {
      renderAlertsTab();
      expect(await screen.findByText(i18n.t('table.colLocationName', { ns: 'common', lng: 'es' }))).toBeTruthy();
      expect(screen.getByText(i18n.t('table.colSizeHa', { ns: 'common', lng: 'es' }))).toBeTruthy();
      expect(screen.getByText(i18n.t('alertsHeaders.disturbanceCaption', { ns: 'common', lng: 'es' }))).toBeTruthy();
      expect(screen.getByText(i18n.t('alertsHeaders.naturalForestSbtn', { ns: 'common', lng: 'es' }))).toBeTruthy();
      expect(screen.getByText(i18n.t('alertsHeaders.jrcForest', { ns: 'common', lng: 'es' }))).toBeTruthy();
      expect(screen.getByText(i18n.t('alertsHeaders.allAlerts', { ns: 'common', lng: 'es' }))).toBeTruthy();
    } finally {
      await i18n.changeLanguage(prev || 'en');
    }
  });

  it('seeds alertRange via onAlertRangeChange once after first load', async () => {
    const onAlertRangeChange = vi.fn();
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: WINDOW_FIXTURE,
      aggregate: null,
      rows: [],
    } as any);

    renderAlertsTab({ alertRange: null, onAlertRangeChange });

    await waitFor(() => {
      expect(onAlertRangeChange).toHaveBeenCalledTimes(1);
      expect(onAlertRangeChange).toHaveBeenCalledWith({ start: '2024-01-01', end: '2024-06-30' });
    });
  });

  it('does not re-seed when alertRange is set back to null after having already seeded once', async () => {
    const onAlertRangeChange = vi.fn();
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: WINDOW_FIXTURE,
      aggregate: null,
      rows: [],
    } as any);

    const { rerender } = render(
      <AlertsTab
        listId="list-1"
        analyses={['alerts']}
        lossYears={SHARED_LOSS_YEARS}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={onAlertRangeChange}
      />
    );

    await waitFor(() => {
      expect(onAlertRangeChange).toHaveBeenCalledTimes(1);
      expect(onAlertRangeChange).toHaveBeenCalledWith({ start: '2024-01-01', end: '2024-06-30' });
    });

    onAlertRangeChange.mockClear();

    // Re-render simulating a manual filter clear (props are now alertRange=null, after an initial non-null range was used or cleared).
    // In a real stateful container, the parent sets alertRange to the seed range first, and then the user clears it back to null.
    // Simulate that standard state transition: the parent receives the seed, sets state, and then the user clears to null.
    rerender(
      <AlertsTab
        listId="list-1"
        analyses={['alerts']}
        lossYears={SHARED_LOSS_YEARS}
        onLossYearsChange={() => {}}
        alertRange={{ start: '2024-01-01', end: '2024-06-30' }}
        onAlertRangeChange={onAlertRangeChange}
      />
    );

    // Now simulate the user clearing to null:
    rerender(
      <AlertsTab
        listId="list-1"
        analyses={['alerts']}
        lossYears={SHARED_LOSS_YEARS}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={onAlertRangeChange}
      />
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onAlertRangeChange).not.toHaveBeenCalled();
  });

  it('does not seed when alertRange is already set', async () => {
    const onAlertRangeChange = vi.fn();
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: WINDOW_FIXTURE,
      aggregate: null,
      rows: [],
    } as any);

    renderAlertsTab({
      alertRange: { start: '2024-03-01', end: '2024-04-01' },
      onAlertRangeChange,
    });

    await waitFor(() => {
      expect(vi.mocked(getAlerts)).toHaveBeenCalled();
    });
    expect(onAlertRangeChange).not.toHaveBeenCalledWith({ start: '2024-01-01', end: '2024-06-30' });
  });

  it('does not seed when window is null', async () => {
    const onAlertRangeChange = vi.fn();
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [],
    } as any);

    renderAlertsTab({ alertRange: null, onAlertRangeChange });

    await waitFor(() => {
      expect(vi.mocked(getAlerts)).toHaveBeenCalled();
    });
    expect(onAlertRangeChange).not.toHaveBeenCalled();
  });

  it('failing-negative-control: does not seed when floor/stamp are missing', async () => {
    const onAlertRangeChange = vi.fn();
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: {
        ...WINDOW_FIXTURE,
        floor: null,
      },
      aggregate: null,
      rows: [],
    } as any);

    renderAlertsTab({ alertRange: null, onAlertRangeChange });

    await waitFor(() => {
      expect(vi.mocked(getAlerts)).toHaveBeenCalled();
    });
    expect(onAlertRangeChange).not.toHaveBeenCalled();
  });

  it('regression: keeps previously rendered rows visible when the second seed fetch fails', async () => {
    vi.mocked(getAlerts)
      .mockResolvedValueOnce({
        list_id: 'list-1',
        window: WINDOW_FIXTURE,
        aggregate: null,
        rows: [
          {
            location_id: 410,
            name: 'Seeded Row',
            load_order: 0,
            status: 'ok',
            error: null,
            wire_state: 'Complete',
            total_area_ha: 100,
            alert_area_ha: 2,
            sbtn_alert_area_ha: 1,
            jrc_alert_area_ha: 1,
            window_start: null,
          },
        ],
      } as any)
      .mockRejectedValueOnce(new Error('seed refetch failed'));

    const Harness = () => {
      const [alertRange, setAlertRange] = useState<{ start: string; end: string } | null>(null);
      return (
        <AlertsTab
          listId="list-1"
          lossYears={SHARED_LOSS_YEARS}
          onLossYearsChange={() => {}}
          alertRange={alertRange}
          onAlertRangeChange={setAlertRange}
        />
      );
    };

    render(<Harness />);

    await screen.findByText('Seeded Row');
    await waitFor(() => {
      expect(vi.mocked(getAlerts)).toHaveBeenNthCalledWith(2, 'list-1', '2024-01-01', '2024-06-30');
    });

    await waitFor(() => {
      expect(screen.getByText('Seeded Row')).toBeTruthy();
    });
    expect(screen.queryByText('seed refetch failed')).toBeNull();
    expect(screen.getByRole('button', { name: /download csv/i })).toBeTruthy();
  });

  it('regression: foreground refetch failure with prior data shows ErrorPanel instead of stale rows', async () => {
    vi.mocked(getAlerts)
      .mockResolvedValueOnce({
        list_id: 'list-1',
        window: null,
        aggregate: null,
        rows: [
          {
            location_id: 501,
            name: 'Foreground Row',
            load_order: 0,
            status: 'ok',
            error: null,
            wire_state: 'Complete',
            total_area_ha: 100,
            alert_area_ha: 2,
            sbtn_alert_area_ha: 1,
            jrc_alert_area_ha: 1,
            window_start: null,
          },
        ],
      } as any)
      .mockRejectedValueOnce(new Error('foreground refetch failed'));

    const onAlertRangeChange = vi.fn();
    const { rerender } = render(
      <AlertsTab
        listId="list-1"
        lossYears={SHARED_LOSS_YEARS}
        onLossYearsChange={() => {}}
        alertRange={{ start: '2024-01-01', end: '2024-02-01' }}
        onAlertRangeChange={onAlertRangeChange}
      />,
    );

    await screen.findByText('Foreground Row');

    rerender(
      <AlertsTab
        listId="list-1"
        lossYears={SHARED_LOSS_YEARS}
        onLossYearsChange={() => {}}
        alertRange={{ start: '2024-03-01', end: '2024-04-01' }}
        onAlertRangeChange={onAlertRangeChange}
      />,
    );

    await waitFor(() => {
      expect(vi.mocked(getAlerts)).toHaveBeenNthCalledWith(2, 'list-1', '2024-03-01', '2024-04-01');
    });

    await screen.findByText('foreground refetch failed');
    expect(screen.queryByText('Foreground Row')).toBeNull();
    expect(screen.queryByRole('button', { name: /download csv/i })).toBeNull();
  });

  it('renders 1-based Order values and em-dash for aggregate row', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: {
        location_id: -1,
        name: 'Aggregate',
        load_order: -1,
        status: 'ok',
        error: null,
        wire_state: 'Complete',
        total_area_ha: 300,
        alert_area_ha: 30,
        sbtn_alert_area_ha: 12,
        jrc_alert_area_ha: 18,
        window_start: null,
      },
      rows: [
        {
          location_id: 102,
          name: 'Loc B',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 200,
          alert_area_ha: 0,
          sbtn_alert_area_ha: 0,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
        {
          location_id: 101,
          name: 'Loc A',
          load_order: 1,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 10,
          sbtn_alert_area_ha: 4,
          jrc_alert_area_ha: 6,
          window_start: null,
        },
      ],
    } as any);

    renderAlertsTab();

    await screen.findByText('Loc A');

    const rowA = screen.getByText('Loc A').closest('tr')!;
    const rowB = screen.getByText('Loc B').closest('tr')!;
    expect(orderText(rowA)).toBe('2');
    expect(orderText(rowB)).toBe('1');

    const aggregateRow = screen.getByText('All locations').closest('tr')!;
    expect(aggregateRow.querySelectorAll('td')[0].textContent?.trim()).toBe('—');

    // Shipped composition, wide: the DETAILS/MAP pair sits in the trailing column tagged as the actions
    // column, and no narrow pair is in the DOM (jsdom has no matchMedia, so the wide placement renders).
    const wideTd = rowA.querySelector('.row-actions--wide')!.closest('td')!;
    expect(wideTd.classList.contains('data-cell--actions')).toBe(true);
    expect(wideTd).toBe(Array.from(rowA.querySelectorAll('td')).at(-1));
    expect(rowA.querySelector('.row-actions--narrow')).toBeNull();

    const getNameOrder = () =>
      Array.from(document.querySelectorAll('tbody tr.data-row')).map((tr) =>
        tr.querySelectorAll('td')[1].textContent?.trim(),
      );

    expect(getNameOrder()).toEqual(['Loc A', 'Loc B']);
    const orderHeader = screen.getByRole('columnheader', { name: /order/i });

    fireEvent.click(orderHeader);
    await waitFor(() => {
      expect(getNameOrder()).toEqual(['Loc A', 'Loc B']);
    });

    fireEvent.click(orderHeader);
    await waitFor(() => {
      expect(getNameOrder()).toEqual(['Loc B', 'Loc A']);
    });
  });

  it('failing-negative-control: alerts toolbar has no View Map button and keeps CSV download button', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [],
    } as any);

    renderAlertsTab();
    await screen.findByRole('button', { name: /download csv/i });

    expect(screen.queryByRole('button', { name: /view map/i })).toBeNull();
    expect(screen.getByRole('button', { name: /download csv/i })).toBeTruthy();
  });

  it('applies AlertsTab-only base value class to plain and tinted alert cells', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 201,
          name: 'Plain Zero',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 120,
          alert_area_ha: 0,
          sbtn_alert_area_ha: 0,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
        {
          location_id: 202,
          name: 'Tinted Positive',
          load_order: 1,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 120,
          alert_area_ha: 3,
          sbtn_alert_area_ha: 2,
          jrc_alert_area_ha: 1,
          window_start: null,
        },
      ],
    } as any);

    renderAlertsTab();
    await screen.findByText('Tinted Positive');

    const plainRow = screen.getByText('Plain Zero').closest('tr')!;
    const tintedRow = screen.getByText('Tinted Positive').closest('tr')!;

    const plainValueDiv = plainRow.querySelectorAll('td')[3].querySelector('div');
    const tintedValueDiv = tintedRow.querySelectorAll('td')[3].querySelector('div');

    expect(plainValueDiv?.classList.contains('alerts-cell-value')).toBe(true);
    expect(plainValueDiv?.classList.contains('alerts-cell--present')).toBe(false);

    expect(tintedValueDiv?.classList.contains('alerts-cell-value')).toBe(true);
    expect(tintedValueDiv?.classList.contains('alerts-cell--present')).toBe(true);
  });

  it('renders wire state labels for non-Complete alerts rows', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 203,
          name: 'Processing Alerts',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Processing',
          total_area_ha: 120,
          alert_area_ha: null,
          sbtn_alert_area_ha: null,
          jrc_alert_area_ha: null,
          window_start: null,
        },
      ],
    } as any);

    renderAlertsTab();
    await screen.findByText('Processing Alerts');

    const row = screen.getByText('Processing Alerts').closest('tr')!;
    const cells = row.querySelectorAll('td');
    expect(cells[3].textContent).toContain('Processing…');
    expect(cells[4].textContent).toContain('Processing…');
    expect(cells[5].textContent).toContain('Processing…');
  });

  it('renders withheld aggregate marker once in first analysis metric cell', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      rows: [
        {
          location_id: 204,
          name: 'Complete Alerts',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 120,
          alert_area_ha: 2,
          sbtn_alert_area_ha: 1,
          jrc_alert_area_ha: 1,
          window_start: null,
        },
      ],
      aggregate: {
        location_id: -1,
        name: 'All locations',
        load_order: -1,
        status: 'ok',
        error: null,
        wire_state: 'Complete',
        total_area_ha: null,
        alert_area_ha: null,
        sbtn_alert_area_ha: null,
        jrc_alert_area_ha: null,
        window_start: null,
      },
      pending: 3,
      total: 8,
    } as any);

    renderAlertsTab();
    expect(await screen.findByText('3 of 8 pending')).toBeTruthy();
    expect(screen.getAllByText('3 of 8 pending').length).toBe(1);

    const aggregateRow = screen.getByText('All locations').closest('tr')!;
    const cells = aggregateRow.querySelectorAll('td');
    expect(cells[3].textContent?.trim()).toBe('3 of 8 pending');
    expect(cells[4].textContent?.trim()).toBe('');
    expect(cells[5].textContent?.trim()).toBe('');
  });

  it('uses mapped export error message for download failures', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 302,
          name: 'Export Target',
          load_order: 1,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 120,
          alert_area_ha: 3,
          sbtn_alert_area_ha: 2,
          jrc_alert_area_ha: 1,
          window_start: null,
        },
      ],
    } as any);
    vi.mocked(downloadCsv).mockRejectedValue(
      new ApiError(409, 'Export failed (409)', 'EXPORT_NOTHING_COMPUTED'),
    );
    vi.mocked(exportErrorMessage).mockReturnValue('Translated export message');

    renderAlertsTab();
    await screen.findByText('Export Target');

    fireEvent.click(screen.getByRole('button', { name: /download csv/i }));
    await waitFor(() => {
      expect(screen.getByText('Translated export message')).toBeTruthy();
    });
  });

  it('passes lossYears through to MapView', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 301,
          name: 'Map Target',
          load_order: 1,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 120,
          alert_area_ha: 3,
          sbtn_alert_area_ha: 2,
          jrc_alert_area_ha: 1,
          window_start: null,
        },
      ],
    } as any);

    renderAlertsTab({ lossYears: [2021, 2022, 2024] });
    await screen.findByText('Map Target');

    fireEvent.click(screen.getByRole('button', { name: /^map$/i }));

    const props = vi.mocked(MapView).mock.calls.at(-1)?.[0];
    expect(props).toEqual(expect.objectContaining({ lossYears: [2021, 2022, 2024] }));
  });

  it('AlertsTab main-map context arrives at MapView with surface === "location"', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 401,
          name: 'Pin Target',
          load_order: 1,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 120,
          alert_area_ha: 3,
          sbtn_alert_area_ha: 2,
          jrc_alert_area_ha: 1,
          window_start: null,
        },
      ],
    } as any);

    renderAlertsTab({ lossYears: [2021, 2022, 2024] });
    await screen.findByText('Pin Target');

    fireEvent.click(screen.getByRole('button', { name: /^map$/i }));

    const props = vi.mocked(MapView).mock.calls.at(-1)?.[0];
    expect(props).toBeDefined();
    expect(props!.surface).toBe('location');
  });
});

describe('AlertsTab viz status column', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('the visualization status column renders its header and the Idle status', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 601,
          name: 'Idle Alert',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 1,
          sbtn_alert_area_ha: 1,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
      ],
    } as any);
    vi.mocked(getListVizStatus).mockResolvedValue({
      list_id: 'list-1',
      rows: [{ location_id: 601, viz_status: 'Idle', sort_rank: 2 }],
    } as any);

    renderAlertsTab();

    expect(await screen.findByRole('columnheader', {
      name: new RegExp(i18n.t('table.colVisualization', { ns: 'common' }), 'i'),
    })).toBeTruthy();
    expect(await screen.findByText(i18n.t('viz.status.idle', { ns: 'common' }))).toBeTruthy();
  });

  it('the default sort lists the action-first row before load order (RED against the former load_order order)', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 701,
          name: 'Complete Alert',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 1,
          sbtn_alert_area_ha: 1,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
        {
          location_id: 702,
          name: 'Failed Alert',
          load_order: 1,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 1,
          sbtn_alert_area_ha: 1,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
      ],
    } as any);
    vi.mocked(getListVizStatus).mockResolvedValue({
      list_id: 'list-1',
      rows: [
        { location_id: 701, viz_status: 'Complete', sort_rank: 5 },
        { location_id: 702, viz_status: 'Failed', sort_rank: 0 },
      ],
    } as any);

    renderAlertsTab();
    await screen.findByText('Complete Alert');

    const nameOrder = Array.from(document.querySelectorAll('tbody tr.data-row')).map((tr) =>
      tr.querySelectorAll('td')[1].textContent?.trim(),
    );

    expect(nameOrder[0]).toBe('Failed Alert');
    expect(nameOrder).not.toEqual(['Complete Alert', 'Failed Alert']);
  });

  it('clicking the tag button posts the viz tag and shows the cancel action', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 801,
          name: 'Tag Alert',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 1,
          sbtn_alert_area_ha: 1,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
      ],
    } as any);
    vi.mocked(getListVizStatus).mockResolvedValue({
      list_id: 'list-1',
      rows: [{ location_id: 801, viz_status: 'Idle', sort_rank: 2 }],
    } as any);
    vi.mocked(postVizTag).mockResolvedValue({
      ok: true,
      viz_status: 'Requested',
      sort_rank: 3,
    } as any);

    renderAlertsTab();
    await screen.findByText('Tag Alert');
    const tagButton = document.querySelector('button[data-viz-action="tag"]') as HTMLButtonElement;
    expect(tagButton).toBeTruthy();
    fireEvent.click(tagButton);

    expect(postVizTag).toHaveBeenCalledWith('list-1', 801);
    await waitFor(() => {
      expect(document.querySelector('button[data-viz-action="cancel"]')).toBeTruthy();
    });
  });

  it('a viz status load error shows the hint and still lists the rows', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 901,
          name: 'Fallback Alert',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 1,
          sbtn_alert_area_ha: 1,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
      ],
    } as any);
    vi.mocked(getListVizStatus).mockRejectedValue(new Error('viz down'));

    renderAlertsTab();

    expect(await screen.findByText(i18n.t('viz.loadError', { ns: 'common' }))).toBeTruthy();
    expect(await screen.findByText('Fallback Alert')).toBeTruthy();
  });
});
