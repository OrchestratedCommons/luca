// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import React, { useMemo, useState } from 'react';
import i18n from '../lib/i18n';
import FieldMapSurface from './FieldMapSurface';
import type { FieldMapProposal } from '../types/results';

const proposalOf = (over: Partial<FieldMapProposal> = {}): FieldMapProposal => ({
  format: 'csv',
  supported: true,
  header: ['Plot', 'Lat', 'Lon', 'WKT'],
  targets: [
    {
      target: 'latitude',
      column: 'Lat',
      method: 'exact',
      sample_values: ['5.1'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'longitude',
      column: 'Lon',
      method: 'exact',
      sample_values: ['-75.1'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'geometry',
      column: 'WKT',
      method: 'exact',
      sample_values: ['POINT(-75.1 5.1)'],
      suggested_column: null,
      required: false,
      group: 'geometry',
    },
  ],
  geometry_source: 'point',
  notes: [],
  sample_rows: [['A', '5.1', '-75.1', 'POINT(-75.1 5.1)']],
  size_suggestion: null,
  size_entry_enabled: false,
  ...over,
});

const Harness: React.FC<{ proposal: FieldMapProposal; showGeometry?: boolean }> = ({ proposal, showGeometry = false }) => {
  const [overrides, setOverrides] = useState<Record<string, string>>({});

  const targetColumn = (target: string): string => {
    if (target in overrides) return overrides[target];
    const row = proposal.targets.find((entry) => entry.target === target);
    return row?.column ?? '';
  };

  const confidentlyMapped = useMemo(
    () => proposal.targets.every((row) => !row.required || Boolean(targetColumn(row.target))),
    [proposal, overrides],
  );

  return (
    <I18nextProvider i18n={i18n}>
      <div>
        <FieldMapSurface
          proposal={proposal}
          showAdvanced
          onShowAdvanced={() => undefined}
          targetColumn={targetColumn}
          methodOf={(row) => {
            const chosen = targetColumn(row.target);
            return row.target in overrides ? (chosen ? 'override' : 'none') : row.method;
          }}
          setTargetColumn={(target, column) => setOverrides((prev) => ({ ...prev, [target]: column }))}
          confidentlyMapped={confidentlyMapped}
          missingRequiredTargets={[]}
          singleColumnGeometryVisible={showGeometry}
        />
        <pre data-testid="field-map-overrides">{JSON.stringify(overrides)}</pre>
      </div>
    </I18nextProvider>
  );
};

describe('FieldMapSurface geometry-source disclosure', () => {
  it('disclosure is hidden with the single-column option and re-enables with it', () => {
    // With the single-column geometry option hidden (default), the ambiguity
    // disclosure that would offer the "Use one column…" WKT option is NOT rendered.
    const hidden = render(<Harness proposal={proposalOf({ geometry_source: 'point' })} />);
    expect(screen.queryByTestId('geom-source-disclosure')).toBeNull();
    expect(screen.queryByTestId('field-map-row-geometry')).toBeNull();
    expect(screen.getByTestId('field-map-overrides').textContent).toBe('{}');

    // Negative control: with the hide reverted, the disclosure renders and the
    // WKT (single-column) selection works exactly as before, with overrides unchanged
    // until the user acts and only WKT selectable (point stays blocked).
    hidden.unmount();
    render(<Harness proposal={proposalOf({ geometry_source: 'point' })} showGeometry />);

    expect(screen.getByTestId('geom-source-disclosure')).toBeTruthy();
    expect(screen.getByTestId('geom-source-detected').textContent).toContain('Latitude');
    expect(screen.getByTestId('geom-source-detected').textContent).toContain('Location shape in one column');
    expect(screen.getByTestId('geom-source-effective').textContent).toContain('Latitude');
    expect(screen.getByTestId('field-map-overrides').textContent).toBe('{}');

    const point = screen.getByTestId('geom-source-use-point') as HTMLButtonElement;
    expect(point.disabled).toBe(true);
    expect(screen.getByTestId('geom-source-point-blocked')).toBeTruthy();

    fireEvent.click(screen.getByTestId('geom-source-use-wkt'));
    expect(screen.getByTestId('field-map-overrides').textContent).toBe('{"geometry":"WKT"}');
  });

  it('does not render a disclosure when only one source is available', () => {
    render(
      <Harness
        proposal={proposalOf({
          targets: proposalOf().targets.map((row) => (
            row.target === 'geometry' ? { ...row, column: null, method: 'none' } : row
          )),
          geometry_source: 'point',
        })}
      />,
    );

    expect(screen.queryByTestId('geom-source-disclosure')).toBeNull();
  });
});
