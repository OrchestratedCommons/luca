// SPDX-License-Identifier: Apache-2.0

// The identity, Post-2020 loss and Alerts sections of the location detail drawer.

import React from 'react';
import { useTranslation } from 'react-i18next';
import type { LocationDetail, VizStatusValue } from '../types/results';
import type { PdfEfYearRow, PdfEfSection } from '../lib/pdfReportData';
import { HA, pct, fmtISODate, finiteNumberOrNull } from '../lib/format';
import { assembleLossBars, lossBarsMax } from '../lib/lossChart';
import { isMeasured, wireStateLabel } from '../lib/wireState';
import AreaReconciliationMark from './AreaReconciliationMark';
import InfoChip from './InfoChip';

export type LocationDetailWireSafe = LocationDetail & {
  total_area_ha?: number | null;
  loss_by_year_sbtn?: Record<number, number> | null;
  loss_by_year_jrc?: Record<number, number> | null;
  drivers?: Record<string, number> | null;
  dominant_driver?: string | null;
  sbtn_alert_area_ha?: number | null;
  jrc_alert_area_ha?: number | null;
  alert_area_ha?: number | null;
};

interface SectionProps {
  currentDetail: LocationDetailWireSafe;
  totalAreaForPct: number;
}

export const LossSection: React.FC<SectionProps & { post2020State: VizStatusValue | null | undefined }> = ({
  currentDetail,
  totalAreaForPct,
  post2020State,
}) => {
  const { t } = useTranslation(['lists', 'map']);
  const sbtnSeries = currentDetail.loss_by_year_sbtn ?? null;
  const jrcSeries = currentDetail.loss_by_year_jrc ?? null;
  const hasSbtnSeries = sbtnSeries != null;
  const hasJrcSeries = jrcSeries != null;
  const hasAnyLossSeries = hasSbtnSeries || hasJrcSeries;

  const lossBars = hasAnyLossSeries
    ? assembleLossBars(sbtnSeries ?? {}, jrcSeries ?? {})
    : [];
  const lossMax = lossBarsMax(lossBars);
  const lossAllZero = hasAnyLossSeries && lossBars.every((b) => b.sbtn === 0 && b.jrc === 0);

  const totalSbtn = hasSbtnSeries
    ? Object.values(sbtnSeries).reduce((sum, v) => sum + (v ?? 0), 0)
    : null;
  const totalJrc = hasJrcSeries
    ? Object.values(jrcSeries).reduce((sum, v) => sum + (v ?? 0), 0)
    : null;

  const formatHaPctOrBlank = (value: number | null | undefined): string => {
    const safeValue = finiteNumberOrNull(value);
    if (safeValue == null) return '';
    return `${HA(safeValue)} (${pct(safeValue, totalAreaForPct)})`;
  };

  return (
    <div className="section">
      <h3>{t('drawer.lossTitle')}</h3>
      {isMeasured(post2020State) ? (
        <>
          {!hasAnyLossSeries ? null : lossAllZero ? (
            <p className="loss-empty">{t('drawer.lossEmpty')}</p>
          ) : (
            <svg
              className="loss-grouped-chart"
              viewBox="0 0 300 140"
              role="img"
              aria-label={t('drawer.lossAriaLabel')}
            >
              {lossBars.map((b, i) => {
                const groupW = 300 / lossBars.length;
                const barW = groupW * 0.3;
                const gx = i * groupW;
                const sbtnH = (b.sbtn / lossMax) * 100;
                const jrcH = (b.jrc / lossMax) * 100;
                return (
                  <g key={b.year}>
                    {hasSbtnSeries && (
                      <rect className="loss-bar loss-bar--sbtn"
                        x={gx + groupW * 0.15} y={110 - sbtnH} width={barW} height={sbtnH} />
                    )}
                    {hasJrcSeries && (
                      <rect className="loss-bar loss-bar--jrc"
                        x={gx + groupW * 0.55} y={110 - jrcH} width={barW} height={jrcH} />
                    )}
                    <text className="loss-bar-label" x={gx + groupW / 2} y={125}
                      textAnchor="middle">{b.year}</text>
                  </g>
                );
              })}
            </svg>
          )}
          {hasAnyLossSeries && (
            <div className="loss-legend">
              {hasSbtnSeries && (
                <span className="loss-legend-item"><span className="loss-swatch loss-swatch--sbtn" /> {t('drawer.legendSbtn')}</span>
              )}
              {hasJrcSeries && (
                <span className="loss-legend-item"><span className="loss-swatch loss-swatch--jrc" /> {t('drawer.legendJrc')}</span>
              )}
            </div>
          )}
          <table className="loss-grid-table">
            <thead>
              <tr>
                <th scope="col">{t('drawer.gridColBasemap')}</th>
                <th scope="col">{t('drawer.gridColAllYears')}</th>
                {lossBars.map(b => <th key={b.year} scope="col">{b.year}</th>)}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">{t('drawer.sbtnLossInHa')} <InfoChip id="post2020_sbtn" /></th>
                <td data-testid="loss-fullperiod-sbtn">{formatHaPctOrBlank(totalSbtn)}</td>
                {lossBars.map(b => (
                  <td key={b.year}>{hasSbtnSeries ? formatHaPctOrBlank(b.sbtn) : ''}</td>
                ))}
              </tr>
              <tr>
                <th scope="row">{t('drawer.jrcLossInHa')} <InfoChip id="post2020_jrc" /></th>
                <td data-testid="loss-fullperiod-jrc">{formatHaPctOrBlank(totalJrc)}</td>
                {lossBars.map(b => (
                  <td key={b.year}>{hasJrcSeries ? formatHaPctOrBlank(b.jrc) : ''}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </>
      ) : (
        <p>{wireStateLabel(t, post2020State)}</p>
      )}
    </div>
  );
};

export const AlertsSection: React.FC<SectionProps & { alertsState: VizStatusValue | null | undefined }> = ({
  currentDetail,
  totalAreaForPct,
  alertsState,
}) => {
  const { t } = useTranslation(['lists', 'map']);
  return (
    <div className="section">
      <h3>{t('drawer.alertsTitle')}</h3>
      {isMeasured(alertsState) ? (
        <>
          <div className="alerts-daterange-caption">
            {t('drawer.alertsWindow')} {fmtISODate(currentDetail.window_start)} → {fmtISODate(currentDetail.window_end)}
          </div>

          {finiteNumberOrNull(currentDetail.alert_area_ha) === 0 ? (
            <div className="alerts-none-detected">
              {t('drawer.noneDetected')} <InfoChip id="alerts_columns" />
            </div>
          ) : (
            <div className="alerts-distribution">
              {[
                {
                  key: 'sbtn',
                  label: t('alertsHeaders.naturalForestSbtn', { ns: 'common' }),
                  value: currentDetail.sbtn_alert_area_ha,
                },
                {
                  key: 'jrc',
                  label: t('alertsHeaders.jrcForest', { ns: 'common' }),
                  value: currentDetail.jrc_alert_area_ha,
                },
                {
                  key: 'all',
                  label: t('alertsHeaders.allAlerts', { ns: 'common' }),
                  value: currentDetail.alert_area_ha,
                },
              ].map(({ key, label, value }, _, allRows) => {
                const maxVal = Math.max(
                  1,
                  ...allRows.map((r) => finiteNumberOrNull(r.value) ?? 0),
                );
                const safeValue = finiteNumberOrNull(value);
                const fillValue = safeValue ?? 0;
                const percentage = (fillValue / maxVal) * 100;
                const fillClass = fillValue > 0 ? 'alerts-hbar-fill--present' : 'alerts-hbar-fill--neutral';
                return (
                  <div key={key} className="alerts-hbar-row">
                    <div className="alerts-hbar-label">{label}</div>
                    <div className="alerts-hbar-outer">
                      <div
                        className={`alerts-hbar-fill alerts-hbar-fill--${key} ${fillClass}`}
                        style={{ width: `${percentage}%` }}
                      ></div>
                    </div>
                    <div className="alerts-hbar-value">
                      {safeValue == null ? '' : `${HA(safeValue)} ha (${pct(safeValue, totalAreaForPct)})`}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <p>{wireStateLabel(t, alertsState)}</p>
      )}
    </div>
  );
};

export const IdentitySection: React.FC<{
  currentDetail: LocationDetailWireSafe;
  nameDraft: string;
  setNameDraft: (value: string) => void;
  annotationDraft: string;
  setAnnotationDraft: (value: string) => void;
  saving: boolean;
  saveError: string | null;
  onSave: () => void;
}> = ({
  currentDetail,
  nameDraft,
  setNameDraft,
  annotationDraft,
  setAnnotationDraft,
  saving,
  saveError,
  onSave,
}) => {
  const { t } = useTranslation(['lists', 'map']);
  return (
    <div className="identity-section">
      <h3>{currentDetail.name || `Location ${currentDetail.location_id}`}</h3>
      {/* The drawer shows the same measured area as the table, so it carries the same
          not-reconciled mark. */}
      <p>
        {t('drawer.totalArea')} {(() => {
          const area = finiteNumberOrNull(currentDetail.total_area_ha);
          return area == null ? '' : `${HA(area)} ha`;
        })()}
        <AreaReconciliationMark
          notReconciled={currentDetail.area_not_reconciled}
          deviation={currentDetail.area_deviation}
        />
      </p>
      <div className="location-edit">
        <label className="location-edit-label">{t('drawer.nameLabel')}
          <input className="location-name-input" value={nameDraft}
                 onChange={e => setNameDraft(e.target.value)} maxLength={200} />
        </label>
        <label className="location-edit-label">{t('drawer.notesLabel')}
          <textarea className="location-annotation-input" value={annotationDraft}
                    onChange={e => setAnnotationDraft(e.target.value)}
                    maxLength={2000} rows={3}
                    placeholder={t('drawer.notesPlaceholder')} />
        </label>
        <div className="location-edit-actions">
          <button type="button" className="download-button" onClick={onSave}
                  disabled={saving}>{saving ? t('drawer.saving') : t('drawer.save')}</button>
          {saveError && <span className="location-edit-error">{saveError}</span>}
        </div>
      </div>
    </div>
  );
};

export type EfSectionView =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'pending'; heading: string }
  | { kind: 'table'; section: PdfEfSection; rows: PdfEfYearRow[] };

/** The location's emissions factors in the report's section order (after the drivers). It renders the report's own
 * section model; nothing is formatted here. While any year is pending no number is shown (F-1). */
export const EfSection: React.FC<{ view: EfSectionView }> = ({ view }) => {
  const { t } = useTranslation(['lists', 'map']);
  const processing = t('wire.state.processing', { ns: 'common' });
  if (view.kind === 'loading') {
    return (
      <div className="section" data-testid="drawer-ef-section">
        <p>{processing}</p>
      </div>
    );
  }
  if (view.kind === 'failed') {
    return (
      <div className="section" data-testid="drawer-ef-section">
        <p role="alert">{t('drawer.loadFailed')}</p>
      </div>
    );
  }
  if (view.kind === 'pending') {
    return (
      <div className="section" data-testid="drawer-ef-section">
        <h3>{view.heading}</h3>
        <p>{processing}</p>
      </div>
    );
  }
  const { section, rows } = view;
  return (
    <div className="section" data-testid="drawer-ef-section">
      <h3>{section.heading}</h3>
      <div className="ef-unit-line">{section.unitLine}</div>
      <table className="loss-grid-table ef-detail-table">
        <thead>
          <tr>
            {section.columns.map((c) => (
              <th key={c} scope="col">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.yearText}>
              <th scope="row">{r.yearText}</th>
              {r.stateText != null ? (
                <td colSpan={section.columns.length - 1}>{r.stateText}</td>
              ) : (
                <>
                  {r.cells.map((c, i) => (
                    <td key={i}>{c}</td>
                  ))}
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.filter((r) => r.warning).map((r) => (
        <div key={r.yearText} className="ef-outside-coverage"><span>{r.yearText}</span> <span>{r.warning}</span></div>
      ))}
    </div>
  );
};
