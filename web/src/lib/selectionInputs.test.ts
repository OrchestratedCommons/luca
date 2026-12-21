// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { parseSourceCrsError } from './crsDeclaration';
import {
  crsChoicesFrom,
  crsHintFrom,
  crsPolicyAccepted,
  crsPolicyFrom,
  crsQuestionApplies,
  pairCandidatesFrom,
  type CoordinateColumns,
} from './selectionInputs';
import type { FieldMapProposal, UploadError } from '../types/results';

const APPLICABLE_COLUMNS: CoordinateColumns = {
  latitude: 'Lat',
  longitude: 'Lon',
  geometry: '',
};

const NO_AXES_COLUMNS: CoordinateColumns = {
  latitude: '',
  longitude: '',
  geometry: '',
};

const ONE_AXIS_COLUMNS: CoordinateColumns = {
  latitude: 'Lat',
  longitude: '',
  geometry: '',
};

const WKT_COLUMNS: CoordinateColumns = {
  latitude: 'Lat',
  longitude: 'Lon',
  geometry: 'geometry',
};

const proposalOf = (overrides: Partial<FieldMapProposal> = {}): FieldMapProposal => ({
  format: 'csv',
  supported: true,
  header: ['Lat', 'Lon'],
  targets: [],
  geometry_source: 'point',
  notes: [],
  sample_rows: [],
  size_suggestion: null,
  size_entry_enabled: false,
  ...overrides,
});

const errorOf = (code: string, detail: Record<string, unknown> = {}): UploadError => ({
  status: 422,
  code,
  message: code,
  detail,
});

describe('selectionInputs.crsQuestionApplies + policy guards', () => {
  it('returns true for wkt and intrinsic-file, false for no axes and one-axis-only', () => {
    expect(crsQuestionApplies(WKT_COLUMNS, proposalOf())).toBe(true);
    expect(crsQuestionApplies(APPLICABLE_COLUMNS, proposalOf({ geometry_source: 'file' }))).toBe(true);
    expect(crsQuestionApplies(NO_AXES_COLUMNS, proposalOf())).toBe(false);
    expect(crsQuestionApplies(ONE_AXIS_COLUMNS, proposalOf())).toBe(false);
    expect(crsQuestionApplies(APPLICABLE_COLUMNS, proposalOf())).toBe(true);
  });

  it('opens the CRS policy for wkt and intrinsic-file, while no-axis and one-axis stay not_applicable', () => {
    const nonCrs = errorOf('FIELD_MAP_INVALID');
    for (const columns of [NO_AXES_COLUMNS, ONE_AXIS_COLUMNS]) {
      expect(crsPolicyFrom(nonCrs, columns, proposalOf())).toEqual({ kind: 'not_applicable' });
      expect(crsPolicyAccepted(columns, proposalOf())).toEqual({ kind: 'not_applicable' });
    }

    const requiredDetail = { choices: ['EPSG:3857', 'EPSG:4326'], hint: 'EPSG:3857' };
    const requiredErr = errorOf('SOURCE_CRS_REQUIRED', requiredDetail);
    for (const columns of [WKT_COLUMNS, APPLICABLE_COLUMNS]) {
      expect(crsQuestionApplies(columns, proposalOf())).toBe(true);
      expect(crsPolicyFrom(null, columns, proposalOf())).toEqual({ kind: 'unknown' });
      expect(crsPolicyFrom(requiredErr, columns, proposalOf())).toEqual({
        kind: 'required',
        maxAbsCoordinate: null,
        locations: null,
      });
      expect(crsPolicyAccepted(columns, proposalOf())).toEqual({ kind: 'not_refuted' });
    }

    const fileProposal = proposalOf({ geometry_source: 'file' });
    expect(crsPolicyFrom(null, APPLICABLE_COLUMNS, fileProposal)).toEqual({ kind: 'unknown' });
    expect(crsPolicyFrom(requiredErr, APPLICABLE_COLUMNS, fileProposal)).toEqual({
      kind: 'required',
      maxAbsCoordinate: null,
      locations: null,
    });
    expect(crsPolicyAccepted(APPLICABLE_COLUMNS, fileProposal)).toEqual({ kind: 'not_refuted' });
  });
});

describe('selectionInputs policy for applicable pairs', () => {
  it('returns unknown with both axes chosen and no error', () => {
    expect(crsPolicyFrom(null, APPLICABLE_COLUMNS, proposalOf())).toEqual({ kind: 'unknown' });
  });

  it('RED witness target: crsPolicyAccepted(applicable) is not_refuted, not unknown', () => {
    expect(crsPolicyAccepted(APPLICABLE_COLUMNS, proposalOf())).toEqual({ kind: 'not_refuted' });
  });

  it('RED witness target: crsPolicyFrom(non-crs error, applicable) is not_refuted, not unknown', () => {
    expect(crsPolicyFrom(errorOf('FIELD_MAP_INVALID', {}), APPLICABLE_COLUMNS, proposalOf())).toEqual({
      kind: 'not_refuted',
    });
  });
});

describe('selectionInputs choices + hint projections', () => {
  it('distinguishes unknown choices from known-empty and preserves order/membership verbatim', () => {
    expect(crsChoicesFrom(null)).toEqual({ known: false });
    expect(crsChoicesFrom(errorOf('FIELD_MAP_INVALID', { choices: ['A'] }))).toEqual({ known: false });

    const ordered = ['X', 'A', 'X'];
    expect(crsChoicesFrom(errorOf('SOURCE_CRS_REQUIRED', { choices: ordered }))).toEqual({
      known: true,
      values: ordered,
    });

    expect(crsChoicesFrom(errorOf('SOURCE_CRS_REQUIRED', { choices: [] }))).toEqual({
      known: true,
      values: [],
    });

    expect(crsChoicesFrom(errorOf('SOURCE_CRS_REQUIRED', { choices: ['A', 1] }))).toEqual({
      known: true,
      values: [],
    });
  });

  it('maps hint known-state by code path, including INVALID as known:false', () => {
    expect(crsHintFrom(null)).toEqual({ known: false });
    expect(crsHintFrom(errorOf('FIELD_MAP_INVALID', {}))).toEqual({ known: false });
    expect(crsHintFrom(errorOf('SOURCE_CRS_INVALID', { source_crs: 'bad', choices: ['A'] }))).toEqual({
      known: false,
    });

    expect(crsHintFrom(errorOf('SOURCE_CRS_REQUIRED', { choices: ['A'], hint: null }))).toEqual({
      known: true,
      value: null,
    });

    expect(crsHintFrom(errorOf('SOURCE_CRS_REQUIRED', { choices: ['A'], hint: 'hint-crs' }))).toEqual({
      known: true,
      value: 'hint-crs',
    });

    expect(crsHintFrom(errorOf('SOURCE_CRS_REQUIRED', { choices: ['A'] }))).toEqual({
      known: true,
      value: null,
    });
  });

  it('pins the seam input on both carriers at once (required + known empty choices)', () => {
    const err = errorOf('SOURCE_CRS_REQUIRED', { choices: [] });
    expect(crsPolicyFrom(err, APPLICABLE_COLUMNS, proposalOf())).toEqual({
      kind: 'required',
      maxAbsCoordinate: null,
      locations: null,
    });
    expect(crsChoicesFrom(err)).toEqual({ known: true, values: [] });
  });
});

describe('selectionInputs policy number mapping', () => {
  it('maps invalid refusals to required with null numbers', () => {
    expect(
      crsPolicyFrom(
        errorOf('SOURCE_CRS_INVALID', { source_crs: 'EPSG:9999', choices: ['EPSG:4326'] }),
        APPLICABLE_COLUMNS,
        proposalOf(),
      ),
    ).toEqual({ kind: 'required', maxAbsCoordinate: null, locations: null });
  });

  it('projects required numbers when numeric and null when absent/non-numeric', () => {
    expect(
      crsPolicyFrom(
        errorOf('SOURCE_CRS_REQUIRED', {
          choices: ['EPSG:4326'],
          max_abs_coordinate: 500000,
          locations: 3,
        }),
        APPLICABLE_COLUMNS,
        proposalOf(),
      ),
    ).toEqual({ kind: 'required', maxAbsCoordinate: 500000, locations: 3 });

    expect(
      crsPolicyFrom(
        errorOf('SOURCE_CRS_REQUIRED', {
          choices: ['EPSG:4326'],
          max_abs_coordinate: '500000',
          locations: null,
        }),
        APPLICABLE_COLUMNS,
        proposalOf(),
      ),
    ).toEqual({ kind: 'required', maxAbsCoordinate: null, locations: null });
  });
});

describe('selectionInputs pair candidates', () => {
  it('covers every pair-candidate case and duplicate-row determinism', () => {
    expect(pairCandidatesFrom(null)).toEqual({ kind: 'no_proposal' });

    expect(pairCandidatesFrom(proposalOf({ geometry_source: 'file' }))).toEqual({ kind: 'none' });

    expect(
      pairCandidatesFrom(
        proposalOf({
          targets: [{ target: 'latitude', column: 'Lat', method: 'exact', sample_values: [], suggested_column: null, required: true, group: 'geometry' }],
        }),
      ),
    ).toEqual({ kind: 'none' });

    expect(
      pairCandidatesFrom(
        proposalOf({
          targets: [
            { target: 'latitude', column: 'Lat', method: 'exact', sample_values: [], suggested_column: null, required: true, group: 'geometry' },
            { target: 'longitude', column: null, method: 'exact', sample_values: [], suggested_column: null, required: true, group: 'geometry' },
          ],
        }),
      ),
    ).toEqual({ kind: 'none' });

    expect(
      pairCandidatesFrom(
        proposalOf({
          targets: [
            { target: 'latitude', column: 'Lat', method: 'exact', sample_values: [], suggested_column: 'Lat_s', required: true, group: 'geometry' },
            { target: 'longitude', column: '', method: 'exact', sample_values: [], suggested_column: 'Lon_s', required: true, group: 'geometry' },
          ],
        }),
      ),
    ).toEqual({ kind: 'none' });

    expect(
      pairCandidatesFrom(
        proposalOf({
          targets: [
            { target: 'latitude', column: 'Coord', method: 'exact', sample_values: [], suggested_column: null, required: true, group: 'geometry' },
            { target: 'longitude', column: 'Coord', method: 'exact', sample_values: [], suggested_column: null, required: true, group: 'geometry' },
          ],
        }),
      ),
    ).toEqual({ kind: 'none' });

    expect(
      pairCandidatesFrom(
        proposalOf({
          targets: [
            { target: 'latitude', column: 'Lat', method: 'exact', sample_values: [], suggested_column: 'Lat_s', required: true, group: 'geometry' },
            { target: 'longitude', column: 'Lon', method: 'exact', sample_values: [], suggested_column: 'Lon_s', required: true, group: 'geometry' },
          ],
        }),
      ),
    ).toEqual({ kind: 'one', value: { latitude: 'Lat', longitude: 'Lon' } });

    expect(
      pairCandidatesFrom(
        proposalOf({
          targets: [
            { target: 'latitude', column: 'Lat', method: 'exact', sample_values: [], suggested_column: null, required: true, group: 'geometry' },
            { target: 'latitude', column: 'Lat2', method: 'exact', sample_values: [], suggested_column: null, required: true, group: 'geometry' },
            { target: 'longitude', column: 'Lon', method: 'exact', sample_values: [], suggested_column: null, required: true, group: 'geometry' },
          ],
        }),
      ),
    ).toEqual({ kind: 'one', value: { latitude: 'Lat', longitude: 'Lon' } });
  });
});

describe('selectionInputs agreement with parseSourceCrsError where parser is non-null', () => {
  it('keeps choices/hint aligned with parseSourceCrsError on the shared population', () => {
    const rows: UploadError[] = [
      errorOf('SOURCE_CRS_REQUIRED', {
        choices: ['EPSG:3857', 'EPSG:4326'],
        hint: 'EPSG:3857',
        max_abs_coordinate: 700000,
        locations: 2,
      }),
      errorOf('SOURCE_CRS_REQUIRED', {
        choices: ['EPSG:4326'],
        hint: null,
      }),
      errorOf('SOURCE_CRS_INVALID', {
        source_crs: 'EPSG:9999',
        choices: ['EPSG:4326', 'EPSG:3857'],
      }),
      errorOf('SOURCE_CRS_REQUIRED', { choices: [] }),
      errorOf('FIELD_MAP_INVALID', {}),
    ];

    for (const err of rows) {
      const parsed = parseSourceCrsError(err);
      if (!parsed) continue;

      expect(crsChoicesFrom(err)).toEqual({ known: true, values: parsed.choices });

      if (parsed.kind === 'required') {
        expect(crsHintFrom(err)).toEqual({ known: true, value: parsed.hint });
      } else {
        expect(crsHintFrom(err)).toEqual({ known: false });
      }
    }
  });
});
