// SPDX-License-Identifier: Apache-2.0
//
// The data attribution the footer, the CSV sidecar and the PDF report cite, read from the server (one source of
// the text), with a fixed fallback for when the read fails.

import i18n from 'i18next';
import { fetchJson } from './client';

/** One component of a dataset (for example GLAD-L inside the integrated alerts) and the citations it needs. */
export interface AttributionComponent {
  key: string;
  name: string;
  citations: string[];
}

/** One dataset's credit: its own citations, and the components whose citations nest under it. */
export interface AttributionDataset {
  key: string;
  name: string;
  license: string;
  citations: string[];
  components: AttributionComponent[];
}

/** One rendered line of the block: 0 general, 1 dataset heading, 2 citation (nested under its dataset). */
export interface AttributionEntry {
  level: number;
  text: string;
}

/** The data attribution block served by GET /api/attribution (single source: app/results/attribution.py). */
export interface Attribution {
  accessed_on: string;
  synthetic: boolean;
  /** The rendered hierarchy every surface draws from (the CSV prefix and the PDF indent both follow `level`). */
  entries: AttributionEntry[];
  /** The entries' texts alone, without their level. */
  lines: string[];
  /** The same hierarchy structured, for a surface that nests it as elements (the data-sources footer). */
  datasets: AttributionDataset[];
  method_note: string;
  terms_url: string;
  /** The language the server wrote the text in. It reads the luc_lang cookie that lib/i18n.ts sets, so the
   *  footer, the CSV block and the PDF follow the language chosen in the app (en when it is not set). */
  lang?: string;
}

/** WRI's Data Explorer page for the GNW Self-Hosted Monitoring datasets: the reference for where the data comes from. */
export const DATA_EXPLORER_URL = 'https://datasets.wri.org/datasets/gnw-self-hosted-monitoring';

export type AttributionAnalysis = 'post2020' | 'alerts' | 'detail' | 'detail_ef' | 'ef';

/** The attribution for one list's output (its access date, its datasets), or the general block. */
export function getAttribution(listId?: string, analysis: AttributionAnalysis = 'detail'): Promise<Attribution> {
  const query = new URLSearchParams({ analysis }).toString();
  return listId
    ? fetchJson<Attribution>(`/api/lists/${encodeURIComponent(listId)}/attribution?${query}`)
    : fetchJson<Attribution>(`/api/attribution?${query}`);
}

/**
 * The block a PDF carries when GET /api/attribution cannot be read (the server owns the full text; this
 * keeps the GNW citation and the dataset names so no report goes out without attribution).
 */
export function fallbackAttributionEntries(
  today: Date = new Date(),
  analysis: AttributionAnalysis = 'detail',
): AttributionEntry[] {
  const iso = today.toISOString().slice(0, 10);
  // The wording is in the locale catalogs (common:attributionFallback), in the language in use.
  return [
    { level: 0, text: i18n.t('common:attributionFallback.citation', { year: iso.slice(0, 4), date: iso }) },
    // The shared datasets line names JRC and SBTN (year-2020 baselines the EF analysis never reads), so the 'ef'
    // fallback carries its own line naming the tree cover loss dataset only (mirrors the server's EF credit list).
    {
      level: 0,
      text: i18n.t(analysis === 'ef' ? 'common:attributionFallback.datasetsEf' : 'common:attributionFallback.datasets', { file: 'DATA-ATTRIBUTION.md' }),
    },
    // A list that opted in to emissions factors also read the emissions datasets.
    ...(analysis === 'detail_ef' || analysis === 'ef' ? [{ level: 0, text: i18n.t('common:attributionFallback.emissions') }] : []),
  ];
}
