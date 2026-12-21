// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, useState } from 'react';
import i18n from 'i18next';
import {
  getListVizStatus,
  postVizCancel,
  postVizRetry,
  postVizTag,
} from '../api/endpoints';
import type { VizStatusMutationResult, VizStatusValue } from '../types/results';

export interface VizStatusEntry {
  viz_status: VizStatusValue;
  sort_rank: number;
  error_message?: string | null;
  /** The closed reason a row is not Ready, rendered by VizStatusCell as the
   *  sentence on an Idle row. */
  failure_reason?: string | null;
  /** The version date for a `version_unavailable:<cause>` row. */
  version_date?: string | null;
  /** The row's UTC timestamp, whose LOCAL date a `cleared` row shows. */
  updated_at?: string | null;
}

export type VizStatusMap = Record<number, VizStatusEntry>;

export interface UseVizStatusesResult {
  statuses: VizStatusMap;
  loading: boolean;
  error: string | null;
  actingId: number | null;
  tag: (locationId: number) => Promise<void>;
  retry: (locationId: number) => Promise<void>;
  cancel: (locationId: number) => Promise<void>;
  refetch: () => void;
}

export const RANK_IDLE = 2;

// Read at call time, so the fallback follows the language in use when the error happens.
const loadError = (): string => i18n.t('common:viz.loadStatusFailed');
const actionError = (): string => i18n.t('common:viz.actionFailed');

function toErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export function useVizStatuses(listId: string): UseVizStatusesResult {
  const [statuses, setStatuses] = useState<VizStatusMap>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actingId, setActingId] = useState<number | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const requestIdRef = useRef(0);
  const listIdRef = useRef(listId);
  listIdRef.current = listId;

  useEffect(() => {
    const requestId = ++requestIdRef.current;
    let cancelled = false;

    const run = async () => {
      try {
        setLoading(true);
        setError(null);

        const resp = await getListVizStatus(listId);
        if (cancelled || requestId !== requestIdRef.current) return;

        const map: VizStatusMap = {};
        for (const row of resp.rows) {
          if (row.location_id < 0) continue;
          map[row.location_id] = {
            viz_status: row.viz_status,
            sort_rank: row.sort_rank,
            error_message: row.error_message,
            // Carried for the reason text. `undefined` (not null) when the
            // server omits the field, so an entry for a plain row keeps the shape every
            // existing caller/expectation already sees.
            failure_reason: row.failure_reason ?? undefined,
            version_date: row.version_date ?? undefined,
            updated_at: row.updated_at ?? undefined,
          };
        }
        setStatuses(map);
      } catch (err) {
        if (cancelled || requestId !== requestIdRef.current) return;
        setStatuses({});
        setError(toErrorMessage(err, loadError()));
      } finally {
        if (!cancelled && requestId === requestIdRef.current) {
          setLoading(false);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [listId, reloadTick]);

  const applyMutation = useCallback(
    async (
      locationId: number,
      fn: (id: string, loc: number) => Promise<VizStatusMutationResult>,
    ) => {
      if (actingId !== null) return;

      const startListId = listId;
      const prev = statuses[locationId];
      setActingId(locationId);

      try {
        const result = await fn(listId, locationId);
        if (listIdRef.current !== startListId) return;

        setStatuses((s) => ({
          ...s,
          [locationId]: {
            viz_status: result.viz_status,
            sort_rank: result.sort_rank,
            error_message: result.ok ? null : (result.message ?? prev?.error_message ?? null),
            // The mutation result is the same derived read as the routes, so it carries
            // the reason (and its date) the cell needs after a refused action. A mutation
            // never moves `updated_at`, so the previous one stands (a `cleared` row shows its date).
            failure_reason: result.failure_reason ?? undefined,
            version_date: result.version_date ?? undefined,
            updated_at: prev?.updated_at,
          },
        }));
      } catch (err) {
        if (listIdRef.current !== startListId) return;

        setStatuses((s) => {
          const next = { ...s };
          if (prev) {
            next[locationId] = prev;
          } else {
            delete next[locationId];
          }
          return next;
        });
        setError(toErrorMessage(err, actionError()));
      } finally {
        setActingId((cur) => (cur === locationId ? null : cur));
      }
    },
    [actingId, statuses, listId],
  );

  const tag = useCallback((locationId: number) => applyMutation(locationId, postVizTag), [applyMutation]);
  const retry = useCallback((locationId: number) => applyMutation(locationId, postVizRetry), [applyMutation]);
  const cancel = useCallback((locationId: number) => applyMutation(locationId, postVizCancel), [applyMutation]);
  const refetch = useCallback(() => setReloadTick((n) => n + 1), []);

  return { statuses, loading, error, actingId, tag, retry, cancel, refetch };
}
