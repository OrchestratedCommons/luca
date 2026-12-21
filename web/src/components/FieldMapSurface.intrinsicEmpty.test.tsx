// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import FieldMapSurface from './FieldMapSurface';
import type { FieldMapProposal } from '../types/results';

const baseProposal = (over: Partial<FieldMapProposal> = {}): FieldMapProposal => ({
  format: 'geojson',
  supported: true,
  header: [],
  targets: [
    {
      target: 'location_name',
      column: null,
      method: 'none',
      sample_values: [],
      suggested_column: null,
      required: false,
      group: null,
    },
  ],
  geometry_source: 'file',
  notes: [],
  sample_rows: [],
  size_suggestion: null,
  size_entry_enabled: false,
  ...over,
});

const renderSurface = (
  proposal: FieldMapProposal,
  missingRequiredTargets: string[] = [],
) => render(
  <I18nextProvider i18n={i18n}>
    <FieldMapSurface
      proposal={proposal}
      showAdvanced={false}
      onShowAdvanced={() => undefined}
      targetColumn={() => ''}
      methodOf={(row) => row.method}
      setTargetColumn={() => undefined}
      confidentlyMapped
      missingRequiredTargets={missingRequiredTargets}
    />
  </I18nextProvider>,
);

describe('FieldMapSurface intrinsic empty states', () => {
  it('shows the intrinsic empty state copy when no attributes exist', () => {
    renderSurface(baseProposal({ header: [] }));

    const empty = screen.getByTestId('field-map-empty');
    expect(empty.textContent).toContain(i18n.t('upload.fieldMap.noAttributes', { ns: 'lists' }));
    expect(empty.textContent).toContain(i18n.t('upload.fieldMap.geometryFromFile', { ns: 'lists' }));
    expect(empty.textContent).not.toContain(i18n.t('upload.fieldMap.reupload', { ns: 'lists' }));
  });

  it('uses intrinsic-ready completion copy instead of matched-all copy', () => {
    renderSurface(baseProposal({
      header: ['Location_N', 'Country'],
      sample_rows: [['P-1', 'Synthland']],
    }));

    const complete = screen.getByTestId('field-map-complete');
    expect(complete.textContent).toContain(i18n.t('upload.fieldMap.readyIntrinsic', { ns: 'lists' }));
    expect(complete.textContent).not.toContain(i18n.t('upload.fieldMap.complete', { ns: 'lists' }));
  });

  it('keeps the non-intrinsic empty copy unchanged', () => {
    renderSurface(baseProposal({
      geometry_source: 'point',
      header: [],
      targets: [
        {
          target: 'latitude',
          column: null,
          method: 'none',
          sample_values: [],
          suggested_column: null,
          required: true,
          group: 'geometry',
        },
      ],
    }));

    const empty = screen.getByTestId('field-map-empty');
    expect(empty.textContent).toContain(i18n.t('upload.fieldMap.emptyFile', { ns: 'lists' }));
    expect(empty.textContent).toContain(i18n.t('upload.fieldMap.reupload', { ns: 'lists' }));
  });
});
