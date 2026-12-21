// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import React, { useMemo, useState } from 'react';
import i18n from '../lib/i18n';
import FieldMapSurface from './FieldMapSurface';
import type { FieldMapProposal, FieldMapTarget } from '../types/results';

const proposalOf = (over: Partial<FieldMapProposal> = {}): FieldMapProposal => ({
  format: 'csv',
  supported: true,
  header: ['NameCol', 'COORD_A', 'COORD_B', 'F_0', 'F_1', 'unused_col'],
  targets: [
    {
      target: 'latitude',
      column: 'F_0',
      method: 'synonym',
      sample_values: ['1.0', '2.0'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'longitude',
      column: 'F_1',
      method: 'exact',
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
      suggested_column: 'NameCol',
      required: false,
      group: null,
    },
  ],
  geometry_source: 'point',
  notes: [],
  sample_rows: [
    ['A', '10.1', '1.1', '1.0', '10.0', 'x'],
    ['B', '20.2', '2.2', '2.0', '20.0', 'y'],
    ['C', '30.3', '3.3', '3.0', '30.0', 'z'],
  ],
  size_suggestion: null,
  size_entry_enabled: false,
  ...over,
});

const withTargets = (proposal: FieldMapProposal, targets: FieldMapTarget[]): FieldMapProposal => ({
  ...proposal,
  targets,
});

const Harness: React.FC<{
  proposal: FieldMapProposal;
  startAdvanced?: boolean;
  suppressCompletion?: boolean;
  showGeometry?: boolean;
}> = ({ proposal, startAdvanced = false, suppressCompletion = false, showGeometry = false }) => {
  const [showAdvanced, setShowAdvanced] = useState(startAdvanced);
  const [overrides, setOverrides] = useState<Record<string, string>>({});

  const targetColumn = (target: string): string => {
    if (target in overrides) return overrides[target];
    const row = proposal.targets.find((item) => item.target === target);
    return row?.column ?? '';
  };

  const methodOf = (row: FieldMapTarget) => {
    const chosen = targetColumn(row.target);
    return row.target in overrides ? (chosen ? 'override' : 'none') : row.method;
  };

  const missingRequiredTargets = useMemo(
    () => proposal.targets
      .filter((row) => row.required)
      .filter((row) => !targetColumn(row.target))
      .map((row) => row.target),
    [proposal, overrides],
  );

  const confidentlyMapped = useMemo(
    () => proposal.targets
      .filter((row) => row.required)
      .every((row) => {
        const chosen = targetColumn(row.target);
        const method = methodOf(row);
        return Boolean(chosen) && ['exact', 'normalized', 'override'].includes(method);
      }),
    [proposal, overrides],
  );

  return (
    <I18nextProvider i18n={i18n}>
      <FieldMapSurface
        proposal={proposal}
        showAdvanced={showAdvanced}
        onShowAdvanced={() => setShowAdvanced(true)}
        targetColumn={targetColumn}
        methodOf={methodOf}
        setTargetColumn={(target, column) => setOverrides((prev) => ({ ...prev, [target]: column }))}
        confidentlyMapped={confidentlyMapped}
        missingRequiredTargets={missingRequiredTargets}
        suppressCompletion={suppressCompletion}
        singleColumnGeometryVisible={showGeometry}
      />
    </I18nextProvider>
  );
};

describe('FieldMapSurface', () => {
  it('default-visible when uncertain; confident gets summary and re-entry', async () => {
    const first = render(<Harness proposal={proposalOf()} />);
    expect(screen.getByTestId('field-map-table')).toBeTruthy();
    expect(screen.queryByTestId('field-map-summary')).toBeNull();
    expect(screen.queryByTestId('field-map-geometry-from-file')).toBeNull();

    const confident = proposalOf({
      targets: proposalOf().targets.map((row) => (
        row.target === 'latitude'
          ? { ...row, method: 'exact' }
          : row
      )),
    });

    first.unmount();
    render(<Harness proposal={confident} />);
    expect(await screen.findByTestId('field-map-summary')).toBeTruthy();
    fireEvent.click(screen.getByTestId('field-map-advanced'));
    expect(screen.getByTestId('field-map-table')).toBeTruthy();
  });

  it('name row stays first; single-column geometry option is hidden by default and restored when shown', () => {
    const hidden = render(<Harness proposal={proposalOf()} />);

    const targetList = document.querySelector('.field-map-target-list');
    expect(targetList).toBeTruthy();
    const firstRow = targetList?.querySelector('[data-testid^="field-map-row-"]');
    expect(firstRow?.getAttribute('data-testid')).toBe('field-map-row-location_name');

    // The location-shape-in-one-column (geometry) mapping option is not visible
    // by default, and with it gone the optional-fields disclosure is empty.
    expect(screen.queryByTestId('field-map-row-geometry')).toBeNull();
    expect(screen.queryByTestId('field-map-optional-toggle')).toBeNull();

    // Negative control: with the hide reverted (showGeometry), the geometry row
    // renders again, inside the optional disclosure, and location_name stays excluded
    // from it.
    hidden.unmount();
    render(<Harness proposal={proposalOf()} showGeometry />);
    const toggle = screen.getByTestId('field-map-optional-toggle');
    expect(toggle.textContent).toContain('Optional fields (1)');
    // The geometry row lives in the (collapsed by default) optional disclosure — expand it.
    fireEvent.click(toggle);
    const optionalList = screen.getByTestId('field-map-optional-list');
    expect(within(optionalList).queryByTestId('field-map-row-location_name')).toBeNull();
    expect(within(optionalList).getByTestId('field-map-row-geometry')).toBeTruthy();
  });

  it('shows geometry-from-file copy on intrinsic proposals with attributes', () => {
    render(<Harness proposal={proposalOf({ geometry_source: 'file' })} />);
    expect(screen.getByTestId('field-map-geometry-from-file').textContent)
      .toContain(i18n.t('upload.fieldMap.geometryFromFile', { ns: 'lists' }));
  });

  it('name row stays first and outside optional disclosure; n excludes location_name', () => {
    // `showGeometry` opts back into the (hidden-by-default) single-column geometry
    // option so the optional disclosure is present. The assertion under test (n excludes
    // location_name) is unchanged.
    render(<Harness proposal={proposalOf()} showGeometry />);

    const targetList = document.querySelector('.field-map-target-list');
    expect(targetList).toBeTruthy();
    const firstRow = targetList?.querySelector('[data-testid^="field-map-row-"]');
    expect(firstRow?.getAttribute('data-testid')).toBe('field-map-row-location_name');

    const toggle = screen.getByTestId('field-map-optional-toggle');
    expect(toggle.textContent).toContain('Optional fields (1)');
    fireEvent.click(toggle);
    const optionalList = screen.getByTestId('field-map-optional-list');
    expect(within(optionalList).queryByTestId('field-map-row-location_name')).toBeNull();
  });

  it('right pane lists all columns in order and not-used flips after override', () => {
    render(<Harness proposal={proposalOf()} startAdvanced />);

    const rows = within(screen.getByTestId('field-map-columns')).getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('strong')?.textContent)).toEqual([
      'NameCol',
      'COORD_A',
      'COORD_B',
      'F_0',
      'F_1',
      'unused_col',
    ]);

    expect(screen.getByTestId('field-map-column-F_0').textContent).toContain('→ Latitude');
    expect(screen.getByTestId('field-map-column-COORD_A').textContent).toContain('(not used)');

    fireEvent.change(
      screen.getByLabelText('Column in your file for Latitude (north–south)'),
      { target: { value: 'COORD_A' } },
    );

    expect(screen.getByTestId('field-map-column-F_0').textContent).toContain('(not used)');
    expect(screen.getByTestId('field-map-column-COORD_A').textContent).toContain('→ Latitude');
  });

  it('ten default, expands to fifty, and no expander for shallow files', () => {
    const deepRows = Array.from({ length: 60 }, (_, idx) => [
      `name-${idx + 1}`,
      `ca-${idx + 1}`,
      `cb-${idx + 1}`,
      String(idx + 1),
      String(idx + 101),
      `unused-${idx + 1}`,
    ]);

    const deep = render(<Harness proposal={proposalOf({ sample_rows: deepRows })} />);

    const beforeExpand = screen.getByTestId('field-map-column-F_0').textContent ?? '';
    expect(beforeExpand).toContain('10');
    expect(beforeExpand).not.toContain('11');
    expect(beforeExpand).not.toContain('51');

    fireEvent.click(screen.getByTestId('field-map-samples-toggle'));

    const afterExpand = screen.getByTestId('field-map-column-F_0').textContent ?? '';
    expect(afterExpand).toContain('11');
    expect(afterExpand).toContain('50');
    expect(afterExpand).not.toContain('51');

    deep.unmount();
    render(<Harness proposal={proposalOf({ sample_rows: proposalOf().sample_rows.slice(0, 6) })} />);
    expect(screen.queryByTestId('field-map-samples-toggle')).toBeNull();
  });

  it('does not render the coordinate range warning copy', () => {
    const outOfRange = proposalOf({
      sample_rows: [
        ['A', '3857x', '3857y', '575256.407', '-8435566.04', 'x'],
      ],
    });

    render(<Harness proposal={outOfRange} startAdvanced />);
    expect(screen.queryByText(i18n.t('upload.fieldMap.rangeWarningBoth', { ns: 'lists' }))).toBeNull();
    expect(screen.queryByText(i18n.t('upload.fieldMap.rangeWarningLat', { ns: 'lists' }))).toBeNull();
    expect(screen.queryByText(i18n.t('upload.fieldMap.rangeWarningLon', { ns: 'lists' }))).toBeNull();
  });

  it('hides completion tick when a higher-level blocking condition is active', () => {
    render(<Harness proposal={proposalOf()} suppressCompletion />);
    expect(screen.queryByTestId('field-map-complete')).toBeNull();
  });

  it('blocking follows required payload flag, while location_name remains visible', () => {
    const optionalName = proposalOf();
    const first = render(<Harness proposal={optionalName} />);

    expect(screen.getByTestId('field-map-row-location_name')).toBeTruthy();
    expect(screen.queryByTestId('field-map-required')).toBeNull();
    expect(screen.getByTestId('field-map-complete')).toBeTruthy();

    const requiredName = withTargets(optionalName, optionalName.targets.map((row) => (
      row.target === 'location_name' ? { ...row, required: true } : row
    )));

    first.unmount();
    render(<Harness proposal={requiredName} />);
    const reason = screen.getByTestId('field-map-required');
    expect(reason.textContent).toContain('What each location is called');
    expect(screen.getByTestId('field-map-row-location_name')).toBeTruthy();

    expect(screen.getByTestId('field-map-row-latitude').textContent)
      .toContain(i18n.t('upload.fieldMap.checkThisOne', { ns: 'lists' }));
  });
});
