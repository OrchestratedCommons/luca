// SPDX-License-Identifier: Apache-2.0

import { expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import NewListShell from './NewListShell';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta } from '../types/results';

export const uploadFile = () => {
  const input = screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' }));
  const file = new File(['geo'], 'my-plots.zip', { type: 'application/zip' });
  fireEvent.change(input, { target: { files: [file] } });
};

// Manual field map and missing Area/Radius entry

export const csvProposal = (over: Partial<Record<string, unknown>> = {}) => ({
  format: 'csv',
  supported: true,
  header: ['Plot', 'Lat', 'Long', 'survey_y', 'survey_x'],
  targets: [
    {
      target: 'latitude',
      column: 'Lat',
      method: 'synonym',
      sample_values: ['1.0', '2.0'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'longitude',
      column: 'Long',
      method: 'synonym',
      sample_values: ['10.0', '20.0'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'geometry',
      column: null,
      method: 'none',
      sample_values: [],
      suggested_column: null,
      required: false,
      group: 'geometry',
    },
    {
      target: 'location_name',
      column: null,
      method: 'none',
      sample_values: [],
      suggested_column: 'Plot',
      required: false,
      group: null,
    },
  ],
  geometry_source: 'point',
  notes: [],
  sample_rows: [
    ['A', '1.0', '10.0', '5.5', '50.5'],
    ['B', '2.0', '20.0', '6.5', '60.5'],
  ],
  size_suggestion: null,
  size_entry_enabled: false,
  ...over,
});

export const uploadCsv = () => {
  const input = screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' }));
  const file = new File(['Plot,Lat,Long\n'], 'plots.csv', { type: 'text/csv' });
  fireEvent.change(input, { target: { files: [file] } });
};

export const uploadXlsx = () => {
  const input = screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' }));
  const file = new File(['xlsx-bytes'], 'plots.xlsx', {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  fireEvent.change(input, { target: { files: [file] } });
};

// The unit domain is API-published, so the component under test needs the meta context the real app
// gives it. `MetaValueProvider` injects a payload directly (the same seam `MetaProvider` uses after its
// boot fetch), so these tests drive the real rendering path rather than reaching past the provider.
// `null` is the meta-unavailable state.
export const C4_UNITS = { area: ['ha'], radius: ['km'], buffer: ['m'] };

export const metaWith = (units: Record<string, string[]> | null): AppMeta | null => (units === null ? null : {
  loss_years: [2024, 2025],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.01,
  mixed_threshold: 0.5,
  show_eudr_badge: false,
  units,
});

// `showGeometry` opts the shell back into the (hidden by default) single-column geometry mapping option
// so integration tests can re-enable it (negative control).
export const shellTree = (
  units: Record<string, string[]> | null = C4_UNITS,
  showGeometry = false,
) => (
  <MetaValueProvider value={metaWith(units)}>
    <MemoryRouter>
      <NewListShell singleColumnGeometryVisible={showGeometry} />
    </MemoryRouter>
  </MetaValueProvider>
);

export const renderShell = (
  units: Record<string, string[]> | null = C4_UNITS,
  showGeometry = false,
) => render(shellTree(units, showGeometry));

/**
 * The static unit label rendered for a kind with one unit, read as the user would see it.
 */
export const unitLabelOf = (testId: string): string => {
  const el = screen.getByTestId(testId);
  expect(el.tagName).toBe('SPAN');   // a label, not a control to operate
  return el.getAttribute('data-unit') ?? '';
};

export const chooseEntrySource = (source: 'manual' | 'column') => {
  fireEvent.click(screen.getByTestId(source === 'manual' ? 'size-source-manual' : 'size-source-column'));
};
