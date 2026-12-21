// SPDX-License-Identifier: Apache-2.0
/**
 * The list page's whole-list search + status chips, shared by every per-location table on the page
 * (Post-2020 results, Recent Disturbance Alerts). Controlled: the tab owns the state
 * (`useListTableFilter`), so both tables filter the WHOLE served list and the chip counts are whole-list
 * counts, never the visible page's.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ListStatusFilter } from '../lib/listTable';
import '../styles/ListTableFilterBar.css';

interface ListTableFilterBarProps {
  query: string;
  onQueryChange: (q: string) => void;
  status: ListStatusFilter;
  onStatusChange: (s: ListStatusFilter) => void;
  /** Whole-list counts, one per chip. */
  counts: { all: number; ok: number; error: number };
}

const CHIPS: { value: ListStatusFilter; labelKey: string; countKey: 'all' | 'ok' | 'error' }[] = [
  // The status labels are the app's EXISTING enum vocabulary for a location's result status (enums.status.*),
  // not a second set of words for the same two states.
  { value: 'all', labelKey: 'actions.all', countKey: 'all' },
  { value: 'ok', labelKey: 'enums.status.ok', countKey: 'ok' },
  { value: 'error', labelKey: 'enums.status.error', countKey: 'error' },
];

const ListTableFilterBar: React.FC<ListTableFilterBarProps> = ({
  query,
  onQueryChange,
  status,
  onStatusChange,
  counts,
}) => {
  const { t } = useTranslation('common');
  const searchLabel = t('table.searchLocations');

  return (
    <div className="list-filter-bar">
      <input
        type="search"
        className="list-filter-search"
        value={query}
        placeholder={searchLabel}
        aria-label={searchLabel}
        onChange={(e) => onQueryChange(e.target.value)}
      />
      <div className="list-filter-chips" role="group" aria-label={t('table.filterByStatus')}>
        {CHIPS.map((chip) => (
          <button
            key={chip.value}
            type="button"
            className="list-filter-chip"
            aria-pressed={status === chip.value}
            onClick={() => onStatusChange(chip.value)}
          >
            {t(chip.labelKey)} ({counts[chip.countKey].toLocaleString()})
          </button>
        ))}
      </div>
    </div>
  );
};

export default ListTableFilterBar;
