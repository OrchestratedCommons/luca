// SPDX-License-Identifier: Apache-2.0

import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FieldMapMethod, FieldMapProposal, FieldMapTarget } from '../types/results';
import { detectGeometrySources } from '../lib/geomSource';
import '../styles/FieldMapSurface.css';

const CONFIDENT_METHODS = new Set<FieldMapMethod>(['exact', 'normalized', 'override']);

/**
 * Single-field geometry mapping option.
 *
 * The "location shape in one column" (WKT / structured-data-in-one-column) mapping option is
 * HIDDEN until single-field structured-data -> polygon parsing (points array or embedded geojson
 * string in an XLSX/CSV field) is supported. Hidden, not removed: the code path and its
 * identifiers stay intact. Re-enabling is a one-line visibility change: flip this to `true` (or
 * pass `singleColumnGeometryVisible` to <FieldMapSurface>) and the option renders again.
 */
export const SINGLE_COLUMN_GEOMETRY_VISIBLE = false;

/** The FieldMapTarget target identifier for the single-column geometry option. */
export const SINGLE_COLUMN_GEOMETRY_TARGET = 'geometry';

const middleTruncate = (value: string, max = 56): string => {
  if (value.length <= max) return value;
  const keep = Math.max(8, Math.floor((max - 1) / 2));
  return `${value.slice(0, keep)}…${value.slice(value.length - keep)}`;
};

const targetChipKey = (target: string): string | null => {
  if (target === 'latitude') return 'upload.fieldMap.chip.latitude';
  if (target === 'longitude') return 'upload.fieldMap.chip.longitude';
  if (target === 'geometry') return 'upload.fieldMap.chip.geometry';
  if (target === 'location_name') return 'upload.fieldMap.chip.location_name';
  if (target === 'crop_yield') return 'upload.fieldMap.chip.crop_yield';
  return null;
};

const columnValues = (proposal: FieldMapProposal, column: string, max = 50): string[] => {
  const idx = proposal.header.indexOf(column);
  if (idx < 0) return [];
  const out: string[] = [];
  for (const row of proposal.sample_rows) {
    if (!Array.isArray(row) || idx >= row.length) continue;
    const value = String(row[idx] ?? '').trim();
    if (!value) continue;
    out.push(value);
    if (out.length >= max) break;
  }
  return out;
};

const optionLabel = (proposal: FieldMapProposal, column: string): string => {
  const samples = columnValues(proposal, column, 3).map((v) => middleTruncate(v, 28));
  return samples.length > 0 ? `${column} — ${samples.join(', ')}` : column;
};

type RenderedTarget = {
  row: FieldMapTarget;
  chosen: string;
  method: FieldMapMethod;
  mapped: boolean;
  confident: boolean;
};

const renderRows = (
  proposal: FieldMapProposal,
  targetColumn: (target: string) => string,
  methodOf: (row: FieldMapTarget) => FieldMapMethod,
): RenderedTarget[] => proposal.targets.map((row) => {
  const chosen = targetColumn(row.target);
  const method = methodOf(row);
  return {
    row,
    chosen,
    method,
    mapped: Boolean(chosen),
    confident: Boolean(chosen) && CONFIDENT_METHODS.has(method),
  };
});

const METHOD_ICON: Record<FieldMapMethod, string> = {
  exact: '✓',
  normalized: '✓',
  synonym: '≈',
  override: '✎',
  none: '—',
};

export interface FieldMapSurfaceProps {
  proposal: FieldMapProposal;
  showAdvanced: boolean;
  onShowAdvanced: () => void;
  targetColumn: (target: string) => string;
  methodOf: (row: FieldMapTarget) => FieldMapMethod;
  setTargetColumn: (target: string, column: string) => void;
  confidentlyMapped: boolean;
  missingRequiredTargets: string[];
  suppressCompletion?: boolean;

  /**
   * Whether the single-column geometry ("location shape in one column") mapping option is
   * visible. Defaults to SINGLE_COLUMN_GEOMETRY_VISIBLE (false = hidden). Passing `true`
   * restores the option, e.g. for negative-control tests or a future re-enable.
   */
  singleColumnGeometryVisible?: boolean;
}

const FieldMapSurface: React.FC<FieldMapSurfaceProps> = ({
  proposal,
  showAdvanced,
  onShowAdvanced,
  targetColumn,
  methodOf,
  setTargetColumn,
  confidentlyMapped,
  missingRequiredTargets,
  suppressCompletion = false,
  singleColumnGeometryVisible = SINGLE_COLUMN_GEOMETRY_VISIBLE,
}) => {
  const { t } = useTranslation('lists');
  const [optionalOpen, setOptionalOpen] = useState(false);
  const [expandedSamples, setExpandedSamples] = useState(false);

  const rows = useMemo(
    () => renderRows(proposal, targetColumn, methodOf),
    [proposal, targetColumn, methodOf],
  );

  /**
   * Display-level filter: when the single-column geometry option is hidden, drop its target row
   * from everything the column-mapping UI renders (the mapping select, the optional-fields list,
   * and the right-pane "→" annotations). The full `rows` (renderRows output) is preserved so the
   * code path stays intact.
   */
  const geometryVisible = singleColumnGeometryVisible;
  const visibleRows = useMemo(
    () => (geometryVisible
      ? rows
      : rows.filter((entry) => entry.row.target !== SINGLE_COLUMN_GEOMETRY_TARGET)),
    [rows, geometryVisible],
  );

  const geomSources = useMemo(() => detectGeometrySources(proposal), [proposal]);

  /**
   * When the single-column geometry option is hidden, the geometry-source disclosure (whose only
   * actionable offer is the single-column "Use one column…" button) is also hidden; there is no
   * ambiguity to resolve from the user's side.
   */
  const showGeomSourceDisclosure = geomSources.ambiguous && geometryVisible;

  const rowByTarget = useMemo(
    () => new Map(visibleRows.map((entry) => [entry.row.target, entry])),
    [visibleRows],
  );

  const locationRow = rowByTarget.get('location_name') ?? null;
  const requiredRows = visibleRows.filter((entry) => entry.row.required && entry.row.target !== 'location_name');
  const optionalRows = visibleRows.filter((entry) => !entry.row.required && entry.row.target !== 'location_name');
  const alwaysVisibleRows = locationRow ? [locationRow, ...requiredRows] : requiredRows;

  const columnAssignments = useMemo(() => {
    const byColumn = new Map<string, string[]>();
    for (const column of proposal.header) byColumn.set(column, []);
    for (const entry of visibleRows) {
      if (!entry.chosen) continue;
      const current = byColumn.get(entry.chosen);
      if (current) current.push(entry.row.target);
    }
    return byColumn;
  }, [proposal.header, visibleRows]);

  const hasSharedColumns = Array.from(columnAssignments.values()).some((targets) => targets.length > 1);

  const isIntrinsic = proposal.geometry_source === 'file';
  const showAdvancedSurface = showAdvanced || !confidentlyMapped || isIntrinsic;

  const requiredLabels = missingRequiredTargets.map((target) => t(`upload.fieldMap.target.${target}`));

  const sourceLabel = (source: 'point' | 'wkt'): string => (
    source === 'point'
      ? `${t('upload.fieldMap.target.latitude')} + ${t('upload.fieldMap.target.longitude')}`
      : t('upload.fieldMap.target.geometry')
  );

  const hasDeepSamples = proposal.header.some((column) => columnValues(proposal, column).length > 10);

  if (proposal.header.length === 0) {
    return (
      <div className="field-map-empty" data-testid="field-map-empty">
        {isIntrinsic ? (
          <>
            <p>{t('upload.fieldMap.noAttributes')}</p>
            <p className="new-list-upload-hint">{t('upload.fieldMap.geometryFromFile')}</p>
          </>
        ) : (
          <>
            <p>{t('upload.fieldMap.emptyFile')}</p>
            <p className="new-list-upload-hint">{t('upload.fieldMap.reupload')}</p>
          </>
        )}
      </div>
    );
  }

  if (!showAdvancedSurface) {
    return (
      <>
        <p className="new-list-upload-hint" data-testid="field-map-summary">
          {t('upload.fieldMap.summary')}
        </p>
        <button
          type="button"
          className="new-list-fieldmap-advanced"
          data-testid="field-map-advanced"
          onClick={onShowAdvanced}
        >
          {t('upload.fieldMap.change')}
        </button>
      </>
    );
  }

  return (
    <div className="field-map-surface" data-testid="field-map-table">
      <p className="new-list-upload-hint">{t('upload.fieldMap.instructions')}</p>
      {isIntrinsic && (
        <p className="new-list-upload-hint" data-testid="field-map-geometry-from-file">
          {t('upload.fieldMap.geometryFromFile')}
        </p>
      )}
      <div className="field-map-panes">
        <section className="field-map-pane field-map-pane-left" aria-label={t('upload.fieldMap.colTarget')}>
          <h3>{t('upload.fieldMap.colTarget')}</h3>
          <ul className="field-map-target-list">
            {alwaysVisibleRows.map((entry) => {
              const label = t(`upload.fieldMap.target.${entry.row.target}`);
              const chipKey = targetChipKey(entry.row.target);
              const chipId = chipKey ? `field-map-chip-${entry.row.target}` : undefined;
              return (
                <li
                  key={entry.row.target}
                  className="field-map-target-row"
                  data-testid={`field-map-row-${entry.row.target}`}
                >
                  <div className="field-map-target-head">
                    <span className={`field-map-dot${entry.mapped ? ' is-filled' : ''}`} aria-hidden="true">●</span>
                    <label htmlFor={`field-map-select-${entry.row.target}`} className="field-map-target-label">
                      {label}
                    </label>
                  </div>

                  {chipKey && (
                    <p id={chipId} className="field-map-chip" data-testid={`field-map-chip-${entry.row.target}`}>
                      ⓘ {t(chipKey)}
                    </p>
                  )}

                  <select
                    id={`field-map-select-${entry.row.target}`}
                    value={entry.chosen}
                    aria-label={t('upload.fieldMap.selectAriaLabel', { field: label })}
                    aria-describedby={chipId}
                    onChange={(e) => setTargetColumn(entry.row.target, e.target.value)}
                  >
                    <option value="">{t('upload.fieldMap.notMapped')}</option>
                    {proposal.header.map((column) => (
                      <option key={column} value={column}>{optionLabel(proposal, column)}</option>
                    ))}
                  </select>

                  <p className="field-map-method">
                    <span aria-hidden="true">{METHOD_ICON[entry.method]}</span>
                    {' '}
                    {t(`upload.fieldMap.method.${entry.method}`)}
                    {entry.method === 'synonym' && entry.mapped && (
                      <span className="field-map-uncertain"> · {t('upload.fieldMap.checkThisOne')}</span>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>

          {optionalRows.length > 0 && (
            <div className="field-map-optional-block">
              <button
                type="button"
                className="field-map-optional-toggle"
                data-testid="field-map-optional-toggle"
                onClick={() => setOptionalOpen((open) => !open)}
                aria-expanded={optionalOpen}
              >
                {optionalOpen ? '▾' : '▸'} {t('upload.fieldMap.optionalFields', { count: optionalRows.length })}
              </button>
              {optionalOpen && (
                <ul className="field-map-target-list" data-testid="field-map-optional-list">
                  {optionalRows.map((entry) => {
                    const label = t(`upload.fieldMap.target.${entry.row.target}`);
                    return (
                      <li
                        key={entry.row.target}
                        className="field-map-target-row"
                        data-testid={`field-map-row-${entry.row.target}`}
                      >
                        <label htmlFor={`field-map-select-${entry.row.target}`} className="field-map-target-label">
                          {label}
                        </label>
                        <select
                          id={`field-map-select-${entry.row.target}`}
                          value={entry.chosen}
                          aria-label={t('upload.fieldMap.selectAriaLabel', { field: label })}
                          onChange={(e) => setTargetColumn(entry.row.target, e.target.value)}
                        >
                          <option value="">{t('upload.fieldMap.notMapped')}</option>
                          {proposal.header.map((column) => (
                            <option key={column} value={column}>{optionLabel(proposal, column)}</option>
                          ))}
                        </select>
                        <p className="field-map-method">
                          <span aria-hidden="true">{METHOD_ICON[entry.method]}</span>
                          {' '}
                          {t(`upload.fieldMap.method.${entry.method}`)}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </section>

        <section className="field-map-pane field-map-pane-right" aria-label={t('upload.fieldMap.yourFile')}>
          <h3>{t('upload.fieldMap.yourFile')}</h3>
          <ul className="field-map-column-list" data-testid="field-map-columns">
            {proposal.header.map((column) => {
              const assignments = columnAssignments.get(column) ?? [];
              const values = columnValues(proposal, column);
              const visibleValues = (expandedSamples ? values : values.slice(0, 10))
                .slice(0, 50)
                .map((value) => middleTruncate(value));
              return (
                <li key={column} className="field-map-column-row" data-testid={`field-map-column-${column}`}>
                  <div className="field-map-column-top">
                    <strong>{column}</strong>
                    {assignments.length === 0 ? (
                      <span className="field-map-not-used">({t('upload.fieldMap.notUsed')})</span>
                    ) : (
                      <span className="field-map-mapped-to">
                        → {assignments.map((target) => t(`upload.fieldMap.target.${target}`)).join(', ')}
                      </span>
                    )}
                  </div>
                  {visibleValues.length > 0 && (
                    <div className="field-map-column-values">
                      {visibleValues.join(', ')}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {hasDeepSamples && (
            <button
              type="button"
              className="field-map-samples-toggle"
              data-testid="field-map-samples-toggle"
              onClick={() => setExpandedSamples((open) => !open)}
            >
              {expandedSamples ? t('upload.fieldMap.showFewerSamples') : t('upload.fieldMap.showMoreSamples')}
            </button>
          )}
        </section>
      </div>

      {hasSharedColumns && (
        <p className="new-list-upload-hint" data-testid="field-map-shared-note">{t('upload.fieldMap.multiUseNote')}</p>
      )}

      {showGeomSourceDisclosure && (
        <fieldset className="field-map-geomsource" data-testid="geom-source-disclosure">
          <legend>{t('upload.geomSource.legend')}</legend>
          <p data-testid="geom-source-detected">
            {t('upload.geomSource.detected', {
              sources: geomSources.sources.map((source) => sourceLabel(source)).join(' / '),
            })}
          </p>
          <p data-testid="geom-source-effective">
            {t('upload.geomSource.effective', {
              source: geomSources.effective ? sourceLabel(geomSources.effective) : '—',
            })}
          </p>
          <p className="new-list-upload-hint">{t('upload.geomSource.help')}</p>
          <div className="field-map-geomsource-actions">
            <button
              type="button"
              data-testid="geom-source-use-wkt"
              disabled={!geomSources.geometryColumn}
              onClick={() => {
                if (geomSources.geometryColumn) setTargetColumn('geometry', geomSources.geometryColumn);
              }}
            >
              {t('upload.fieldMap.target.geometry')}
            </button>
            <button type="button" data-testid="geom-source-use-point" disabled>
              {t('upload.fieldMap.target.latitude')} + {t('upload.fieldMap.target.longitude')}
            </button>
          </div>
          <p className="new-list-upload-hint" data-testid="geom-source-point-blocked">
            {t('upload.geomSource.pointBlocked')}
          </p>
        </fieldset>
      )}

      {missingRequiredTargets.length > 0 && (
        <p className="new-list-fieldmap-required" role="alert" data-testid="field-map-required">
          {t('upload.fieldMap.requiredReason', { fields: requiredLabels.join(', ') })}
        </p>
      )}

      {missingRequiredTargets.length === 0 && !suppressCompletion && (
        <p className="field-map-complete" data-testid="field-map-complete" aria-live="polite">
          ✓ {t(isIntrinsic ? 'upload.fieldMap.readyIntrinsic' : 'upload.fieldMap.complete')}
        </p>
      )}
    </div>
  );
};

export default FieldMapSurface;
