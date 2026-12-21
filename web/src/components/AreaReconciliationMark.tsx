// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { useTranslation } from 'react-i18next';
import '../styles/AreaReconciliationMark.css';
import { fixed } from '../lib/format';

/**
 * The not-reconciled mark.
 *
 * Rule: a computed value the system cannot reconcile must be visibly marked, not silently
 * displayed.
 *
 * A location's measured area is the sum of `pixel_area` over a raster clip; the area it was
 * asked for is analytic (a disc of radius r is exactly pi*r^2). When those two cannot be
 * reconciled, showing the measured number alone presents a wrong value identically to a
 * right one. This marks it instead.
 *
 * Form:
 *   - the measured value is shown unchanged by the caller; this renders beside it
 *   - inline and non-blocking: no modal, no coloured alarm, no refusal, just a warning
 *   - muted text + an ⓘ-class glyph
 *
 * Threshold: NEVER evaluated here. `area_not_reconciled` arrives precomputed from the API
 * against `ingest.aoi_area_check_warn_pct` (config-over-hardcoding), so the number lives in
 * exactly one place — the server config.
 */
export interface AreaReconciliationMarkProps {
  /** Server-computed verdict (`|deviation| > ingest.aoi_area_check_warn_pct`). */
  notReconciled?: boolean;
  /** Signed deviation as a fraction: (measured - target)/target. */
  deviation?: number | null;
}

/** Signed percent, one decimal — e.g. -0.9975 -> "-99.8%". */
export function formatDeviation(deviation: number): string {
  const pct = deviation * 100;
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : '';
  return `${sign}${fixed(Math.abs(pct), 1)}%`;
}

const AreaReconciliationMark: React.FC<AreaReconciliationMarkProps> = ({
  notReconciled,
  deviation,
}) => {
  const { t } = useTranslation('common');

  // Both conditions are required: the verdict says unreconciled and there is a deviation to
  // state. A null deviation means there was no analytic target at all; nothing to
  // reconcile against is not evidence of a wrong number, so it is never marked.
  if (!notReconciled || deviation === null || deviation === undefined) return null;
  if (!Number.isFinite(deviation)) return null;

  const label = t('areaCheck.notReconciled', {
    deviation: formatDeviation(deviation),
  });

  return (
    <span className="area-reconciliation-mark" title={label} aria-label={label} role="note">
      <span className="area-reconciliation-mark-glyph" aria-hidden="true">
        ⓘ
      </span>
      <span className="area-reconciliation-mark-text">{label}</span>
    </span>
  );
};

export default AreaReconciliationMark;
