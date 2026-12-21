// SPDX-License-Identifier: Apache-2.0

import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AlertsTab from '../../components/AlertsTab';
import AlertsWindowChip from '../../components/AlertsWindowChip';

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getAlerts: vi.fn(),
    getExportUrl: vi.fn((id: string, analysis: string, start?: string, end?: string) => {
      const qs = new URLSearchParams({ analysis });
      if (start && end) {
        qs.set('start', start);
        qs.set('end', end);
      }
      return `/api/lists/${id}/export?${qs.toString()}`;
    }),
    downloadCsv: vi.fn(() => Promise.resolve()),
  };
});

vi.mock('../../components/MapView', () => ({
  default: (props: any) => (
    <div
      data-testid="mock-map-view"
      data-alert-start={props.alertRange?.start ?? ''}
      data-alert-end={props.alertRange?.end ?? ''}
    />
  ),
}));

vi.mock('../../components/LocationDetailDrawer', () => ({ default: () => null }));

import * as endpoints from '../../api/endpoints';

const AlertsTabHarness: React.FC<{ initialRange?: { start: string; end: string } | null }> = ({
  initialRange = null,
}) => {
  const [alertRange, setAlertRange] = useState<{ start: string; end: string } | null>(initialRange);
  return (
    <AlertsTab
      listId="demo-001"
      lossYears={[2021, 2022]}
      onLossYearsChange={() => {}}
      alertRange={alertRange}
      onAlertRangeChange={setAlertRange}
    />
  );
};

const baseResponse = {
  list_id: 'demo-001',
  aggregate: null,
  rows: [
    {
      location_id: 1,
      name: 'Range Row',
      load_order: 1,
      status: 'ok',
      error: null,
      wire_state: 'Complete',
      total_area_ha: 100,
      alert_area_ha: 11,
      sbtn_alert_area_ha: 7,
      jrc_alert_area_ha: 4,
      window_start: '2026-01-01',
      window_start_mode: 'auto',
      window_end: '2026-06-30',
      window_end_mode: 'auto',
    },
  ],
  window: {
    start_date: '2026-01-01',
    start_mode: 'auto',
    end_date: '2026-06-30',
    end_mode: 'auto',
    floor: '2026-01-01',
    stamp: '2026-06-30',
  },
};

describe('alerts date-range wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('DEFAULT UI export emits no start/end params (mount-null invariant path)', async () => {
    vi.mocked(endpoints.getAlerts).mockResolvedValue(baseResponse as any);

    // The range is held at null (the parent never applies the seed), so the export is read on the mount-null
    // path whenever the table has rendered, not only if the click wins a race against the seeding.
    render(
      <AlertsTab
        listId="demo-001"
        lossYears={[2021, 2022]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );

    await waitFor(() => {
      expect(endpoints.getAlerts).toHaveBeenCalledWith('demo-001', undefined, undefined);
    });

    // The fetch having been made is no sign the table has rendered: wait for the button itself.
    fireEvent.click(await screen.findByRole('button', { name: /download csv/i }));

    await waitFor(() => {
      expect(endpoints.getExportUrl).toHaveBeenCalledWith('demo-001', 'alerts', undefined, undefined);
      expect(endpoints.getExportUrl).not.toHaveBeenCalledWith('demo-001', 'alerts', '2026-01-01', '2026-06-30');
    });
  });

  it('T6: changing date range refetches with start/end AND re-renders table values from the new payload', async () => {
    vi.mocked(endpoints.getAlerts)
      .mockResolvedValueOnce(baseResponse as any)
      .mockResolvedValueOnce({
        ...baseResponse,
        rows: [
          {
            ...baseResponse.rows[0],
            alert_area_ha: 5,
            sbtn_alert_area_ha: 2,
            jrc_alert_area_ha: 3,
            window_start: '2026-02-01',
            window_start_mode: 'custom',
            window_end: '2026-05-15',
            window_end_mode: 'custom',
          },
        ],
        window: {
          ...baseResponse.window,
          start_date: '2026-02-01',
          start_mode: 'custom',
          end_date: '2026-05-15',
          end_mode: 'custom',
        },
      } as any);

    render(<AlertsTabHarness initialRange={{ start: '2026-01-01', end: '2026-06-30' }} />);

    await waitFor(() => {
      expect(endpoints.getAlerts).toHaveBeenNthCalledWith(1, 'demo-001', '2026-01-01', '2026-06-30');
    });

    const allAlertsCellText = () => {
      const row = screen.getByText('Range Row').closest('tr');
      return row?.querySelectorAll('td')[5]?.textContent?.trim();
    };

    await waitFor(() => {
      expect(allAlertsCellText()).toBe('11.00');
    });

    fireEvent.click(document.querySelector('.window-chip-badge') as HTMLElement);
    fireEvent.change(screen.getByLabelText(/Start Date/i), { target: { value: '2026-02-01' } });
    fireEvent.change(screen.getByLabelText(/End Date/i), { target: { value: '2026-05-15' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply Range/i }));

    await waitFor(() => {
      expect(endpoints.getAlerts).toHaveBeenLastCalledWith('demo-001', '2026-02-01', '2026-05-15');
    });

    await waitFor(() => {
      expect(allAlertsCellText()).toBe('5.00');
    });

    fireEvent.click(screen.getByRole('button', { name: /download csv/i }));
    await waitFor(() => {
      expect(endpoints.getExportUrl).toHaveBeenLastCalledWith('demo-001', 'alerts', '2026-02-01', '2026-05-15');
    });
  });

  it('T8: map opens with the same applied range (shared state from table date picker)', async () => {
    vi.mocked(endpoints.getAlerts)
      .mockResolvedValueOnce(baseResponse as any)
      .mockResolvedValueOnce({
        ...baseResponse,
        window: {
          ...baseResponse.window,
          start_date: '2026-02-01',
          start_mode: 'custom',
          end_date: '2026-05-15',
          end_mode: 'custom',
        },
      } as any);

    render(<AlertsTabHarness initialRange={{ start: '2026-01-01', end: '2026-06-30' }} />);

    await waitFor(() => {
      expect(endpoints.getAlerts).toHaveBeenNthCalledWith(1, 'demo-001', '2026-01-01', '2026-06-30');
    });

    fireEvent.click(document.querySelector('.window-chip-badge') as HTMLElement);
    fireEvent.change(screen.getByLabelText(/Start Date/i), { target: { value: '2026-02-01' } });
    fireEvent.change(screen.getByLabelText(/End Date/i), { target: { value: '2026-05-15' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply Range/i }));

    await waitFor(() => {
      expect(endpoints.getAlerts).toHaveBeenLastCalledWith('demo-001', '2026-02-01', '2026-05-15');
    });

    fireEvent.click(screen.getByRole('button', { name: /^map$/i }));
    const map = await screen.findByTestId('mock-map-view');
    expect(map.getAttribute('data-alert-start')).toBe('2026-02-01');
    expect(map.getAttribute('data-alert-end')).toBe('2026-05-15');
  });

  it('Latest Update preset is absent (deferred)', () => {
    render(
      <AlertsWindowChip
        window={{
          start_date: '2026-01-01',
          start_mode: 'auto',
          end_date: '2026-06-30',
          end_mode: 'auto',
          floor: '2026-01-01',
          stamp: '2026-06-30',
        }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /alerts/i }));
    expect(screen.queryByRole('button', { name: /latest update/i })).toBeNull();
  });

  it('T7: rerun stub notice/button is retired from AlertsWindowChip', () => {
    render(
      <AlertsWindowChip
        window={{
          start_date: '2026-01-01',
          start_mode: 'auto',
          end_date: '2026-06-30',
          end_mode: 'auto',
          floor: '2026-01-01',
          stamp: '2026-06-30',
        }}
      />,
    );

    expect(screen.queryByText(/Re-run required/i)).toBeNull();
    expect(screen.queryByText(/\[Re-run alerts\]/i)).toBeNull();
  });
});
