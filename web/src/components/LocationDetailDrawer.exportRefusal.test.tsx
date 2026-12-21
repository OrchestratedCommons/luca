// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import i18n from '../lib/i18n';
import LocationDetailDrawer from './LocationDetailDrawer';
import { ApiError } from '../api/client';

vi.mock('../api/endpoints', async () => {
  const actual = await vi.importActual<typeof import('../api/endpoints')>('../api/endpoints');
  return {
    ...actual,
    getLocationDetail: vi.fn(),
    updateLocation: vi.fn(),
    getLocationExportUrl: vi.fn(() => '/api/lists/demo-001/locations/1/export'),
    downloadCsv: vi.fn(),
  };
});

import { downloadCsv, getLocationDetail } from '../api/endpoints';

const detail = {
  location_id: 1,
  name: 'Location 1',
  total_area_ha: 100,
  centroid_lat: 3,
  centroid_lon: -72,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  loss_by_year_sbtn: { 2021: 1.25, 2022: 2.75 },
  loss_by_year_jrc: { 2021: 2.5, 2022: 1.5 },
  drivers: {},
  alert_area_ha: 12,
  sbtn_alert_area_ha: 8,
  jrc_alert_area_ha: 4,
  window_start: '2026-01-01',
  window_end: '2026-06-30',
  dominant_driver: 'None detected',
  is_tie: false,
};

describe('LocationDetailDrawer export refusal message', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('renders only the localized export-not-finished message', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(detail as any);
    vi.mocked(downloadCsv).mockRejectedValue(
      new ApiError(409, 'Export blocked', 'EXPORT_NOT_FINISHED'),
    );

    render(
      <LocationDetailDrawer
        listId="demo-001"
        locationId={1}
        isOpen={true}
        onClose={() => {}}
      />,
    );

    const downloadButton = await screen.findByRole('button', {
      name: i18n.t('actions.downloadCsv', { ns: 'common' }),
    });
    fireEvent.click(downloadButton);

    const expected = i18n.t('completeness.exportNotFinished', { ns: 'common' });
    const errorNode = await screen.findByText(expected, { selector: '.location-edit-error' });
    expect(errorNode.textContent).toBe(expected);
  });
});
