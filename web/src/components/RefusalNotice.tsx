// SPDX-License-Identifier: Apache-2.0

// The four-arm refusal notice: `GridCellsResponse.unservable_message`, rendered client-side.
// The count comes from `est_render_cells` and the limit from `binding_cells`; the client never
// re-derives either.
//
// Every one of the four quoted numbers comes from `binding_cells`, verbatim, for all four arms.
// It does NOT select a per-arm source and in particular does NOT read `effective_ceiling` /
// `render_bound` / `affordable` from a cached `/api/meta` for three arms and something else for
// the fourth: the `zoom_curve` limit is `int(base * mult)`, request- and zoom-specific, and
// absent from `/api/meta` entirely. One field, one source, four arms.
//
// When `est_render_cells` is `None` (could not be determined) the count clause is omitted, and
// the notice still names the limit and the term; the message never prints a count it did not
// receive. `binding_cells` is never omitted: it is non-null on every response, so there is no
// limit-omitted variant.

import React from 'react';
import { useTranslation } from 'react-i18next';
import type { BindingTerm } from '../types/results';
import { getLocale } from '../lib/i18n';

interface RefusalNoticeProps {
  bindingTerm: BindingTerm;
  bindingCells: number;
  estRenderCells: number | null;
}

const REFUSAL_KEYS: Record<BindingTerm, { count: string; noCount: string }> = {
  analysis_working_set: {
    count: 'refusal.analysis_working_set.count',
    noCount: 'refusal.analysis_working_set.noCount',
  },
  native_render: {
    count: 'refusal.native_render.count',
    noCount: 'refusal.native_render.noCount',
  },
  max_cells: {
    count: 'refusal.max_cells.count',
    noCount: 'refusal.max_cells.noCount',
  },
  zoom_curve: {
    count: 'refusal.zoom_curve.count',
    noCount: 'refusal.zoom_curve.noCount',
  },
};

export const RefusalNotice: React.FC<RefusalNoticeProps> = ({
  bindingTerm,
  bindingCells,
  estRenderCells,
}) => {
  // The refusal SENTENCES live in the `map` namespace; the `enums.bindingTerm.*` TERM
  // labels live ONLY in the `common` namespace. `enumLabel` resolves against whatever
  // `t` it is given and does not pin a namespace here, so the term is resolved
  // EXPLICITLY against `common`; the raw enum value never leaks into a user-facing
  // sentence.
  const { t } = useTranslation(['map', 'common']);
  const keys = REFUSAL_KEYS[bindingTerm];
  const term = String(t(`enums.bindingTerm.${bindingTerm}`, { ns: 'common' }));
  // NOTE: the interpolation key is `cellCount`, NOT `count` — i18next reserves `count`
  // for its plural machinery, and a string-valued `count` option is a type error. The
  // rendered sentence is unchanged ("This area needs N cells").
  //
  // Both numbers format with the APP locale (getLocale()), matching Settings — a bare
  // toLocaleString() would follow the BROWSER locale and print 2,480,000 in one surface
  // and 2.480.000 in the other.
  const options = {
    cellCount: estRenderCells != null ? estRenderCells.toLocaleString(getLocale()) : '',
    limit: bindingCells.toLocaleString(getLocale()),
    term,
  };
  const message = estRenderCells != null ? t(keys.count, options) : t(keys.noCount, options);
  return <span data-refusal-binding-term={bindingTerm}>{message}</span>;
};

export default RefusalNotice;
