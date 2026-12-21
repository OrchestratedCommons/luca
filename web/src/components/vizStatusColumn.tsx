// SPDX-License-Identifier: Apache-2.0

import type { ColumnDef, Row } from '@tanstack/react-table';
import VizStatusCell from './VizStatusCell';
import { RANK_IDLE, type VizStatusEntry, type VizStatusMap } from '../hooks/useVizStatuses';
import type { VizStatusValue } from '../types/results';

interface HasLocationId {
  location_id: number;
}

export interface VizColumnDeps {
  statuses: VizStatusMap;
  actingId: number | null;
  onTag: (locationId: number) => void;
  onRetry: (locationId: number) => void;
  onCancel: (locationId: number) => void;
  t: (key: string) => string;
}

function entryFor(statuses: VizStatusMap, locationId: number): VizStatusEntry {
  return statuses[locationId] ?? { viz_status: 'Idle', sort_rank: RANK_IDLE };
}

export function makeVizStatusColumn<T extends HasLocationId>(deps: VizColumnDeps): ColumnDef<T> {
  const { statuses, actingId, onTag, onRetry, onCancel, t } = deps;

  return {
    id: 'viz_status',
    accessorFn: (row) => row.location_id,
    header: t('table.colVisualization'),
    enableSorting: true,
    sortingFn: (a: Row<T>, b: Row<T>) => {
      const ra = entryFor(statuses, a.original.location_id).sort_rank;
      const rb = entryFor(statuses, b.original.location_id).sort_rank;
      if (ra !== rb) return ra - rb;
      return a.original.location_id - b.original.location_id;
    },
    cell: ({ row }) => {
      if (row.original.location_id === -1) return '—';

      const locationId = row.original.location_id;
      const entry = entryFor(statuses, locationId);
      const status: VizStatusValue = entry.viz_status;

      return (
        <VizStatusCell
          status={status}
          acting={actingId === locationId}
          disabled={actingId !== null && actingId !== locationId}
          errorMessage={entry.error_message}
          // The row's reason, its date and the timestamp a `cleared` row renders,
          // carried from the /viz-status read (and the mutation result).
          failureReason={entry.failure_reason}
          versionDate={entry.version_date}
          updatedAt={entry.updated_at}
          onTag={() => onTag(locationId)}
          onRetry={() => onRetry(locationId)}
          onCancel={() => onCancel(locationId)}
        />
      );
    },
  };
}
