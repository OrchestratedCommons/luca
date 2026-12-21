// SPDX-License-Identifier: Apache-2.0

import type { AlertsWindowMeta, PreflightResponse } from '../types/results';
import { getHealth, getLocationDetail, getLocationPreflight } from '../api/endpoints';
import i18n from '../lib/i18n';

interface LocationLoadSetters {
  setParityFromHealth: (parityState: string) => void;
  setGeometry: (geometry: any) => void;
  setDetailAlertsWindow: (window: AlertsWindowMeta | null) => void;
  setExtentSettled: (settled: boolean) => void;
  setExtentSettledLocationId: (locationId: number | null) => void;
  setPreflight: (preflight: PreflightResponse | null) => void;
  setPreflightError: (message: string | null) => void;
  setPreflightLoading: (loading: boolean) => void;
}

/**
 * Starts the location surface's reads: the preflight size check, then the location detail (geometry and alert
 * window). Returns the cleanup that discards late answers. The caller owns the state and the effect that
 * decides when to start.
 */
export function startLocationLoad({
  listId,
  locationId,
  setParityFromHealth,
  setGeometry,
  setDetailAlertsWindow,
  setExtentSettled,
  setExtentSettledLocationId,
  setPreflight,
  setPreflightError,
  setPreflightLoading,
}: LocationLoadSetters & { listId: string; locationId: number }): () => void {
  let active = true;
  setGeometry(null);
  setDetailAlertsWindow(null);
  setExtentSettled(false);
  setExtentSettledLocationId(null);
  setPreflight(null);
  setPreflightError(null);
  setPreflightLoading(true);

  const fetchGuarded = async () => {
    getHealth()
      .then((h) => {
        if (active && h?.parity_state) setParityFromHealth(h.parity_state);
      })
      .catch(() => {});

    try {
      const pf = await getLocationPreflight(listId, locationId);
      if (!active) return;
      setPreflight(pf);
      if (pf.state === 'beyond') {
        setExtentSettled(true);
        setExtentSettledLocationId(locationId);
        return;
      }
    } catch (err) {
      if (!active) return;
      setPreflightError(err instanceof Error ? err.message : i18n.t('view.preflightFailed', { ns: 'map' }));
      setExtentSettled(true);
      setExtentSettledLocationId(locationId);
      return;
    } finally {
      if (active) setPreflightLoading(false);
    }

    try {
      const detail = await getLocationDetail(listId, locationId);
      if (!active) return;

      // The map's fallback window is the LIST's ONE resolved window (the same one the alerts tab shows),
      // carried with its end's source so the chip captions a configured/stored end honestly. A location's own
      // stored row window is used only when the list-level one is absent (an older server).
      const startDate = detail?.alerts_window_start ?? detail?.window_start;
      const endDate = detail?.alerts_window_end ?? detail?.window_end;
      const detailWindow = startDate && endDate
        ? {
            start_date: startDate,
            start_mode: null,
            end_date: endDate,
            end_mode: null,
            floor: startDate,
            stamp: endDate,
            stamp_source: detail?.alerts_stamp_source ?? null,
          }
        : null;
      setDetailAlertsWindow(detailWindow);

      if (detail && detail.geometry_geojson) setGeometry(detail.geometry_geojson);
    } catch {
      // detail fetch failure falls back to centroid marker/circle
    } finally {
      if (active) {
        setExtentSettled(true);
        setExtentSettledLocationId(locationId);
      }
    }
  };

  fetchGuarded();
  return () => {
    active = false;
  };
}
