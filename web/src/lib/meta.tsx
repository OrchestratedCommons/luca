// SPDX-License-Identifier: Apache-2.0

import React, { createContext, useContext, useEffect, useState } from "react";
import { getMeta } from "../api/endpoints";
import { DRIVER_KEYS } from "./drivers";
import { EfPaletteCeilingError, efAssertCeiling } from "./efPalette";
import { normalizeEfLookback, setEfLookback, setLossYears } from "./lossConfig";
import {
  HYSTERESIS_ZOOM_DEFAULT,
  PROJECTION_M_PER_PX_Z0_DEFAULT,
  RENDER_BAND_DEFAULTS,
  validateRenderBands,
  type RenderBand,
} from "./renderBands";
import type { AppMeta } from "../types/results";

const MetaCtx = createContext<AppMeta | null>(null);

/**
 * Inject a meta value directly, without the boot fetch. The seam MetaProvider itself
 * uses, so a test can drive the real components against a real (or absent) `/api/meta`
 * payload rather than reaching past the provider.
 */
export const MetaValueProvider: React.FC<{ value: AppMeta | null; children: React.ReactNode }> = (
  { value, children },
) => <MetaCtx.Provider value={value}>{children}</MetaCtx.Provider>;

export const MetaProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [meta, setMeta] = useState<AppMeta | null>(null);
  useEffect(() => {
    getMeta().then(m => {
      setLossYears(m.loss_years);
      if (m.ef_lookback) {
        try { efAssertCeiling(m.ef_lookback.years); } catch (e) {
          if (!(e instanceof EfPaletteCeilingError)) throw e;
          console.error(`EF map unavailable: ${(e as Error).message}`);
          m = { ...m, ef_lookback: null };
        }
      }
      const ef = normalizeEfLookback(m.ef_lookback);
      setEfLookback(ef);
      m = { ...m, ef_lookback: ef };
      if (import.meta.env.DEV &&
          JSON.stringify(m.driver_keys) !== JSON.stringify(DRIVER_KEYS)) {
        console.warn("driver_keys drift: /api/meta disagrees with web DRIVER_KEYS order");
      }
      setMeta(m);
    }).catch(() => setMeta(null));
  }, []);
  return <MetaValueProvider value={meta}>{children}</MetaValueProvider>;
};

export const useMeta = () => useContext(MetaCtx);

/**
 * The API-published unit domain, or `null` when meta has not arrived. `null` is a
 * FIRST-CLASS state the sizing UI must handle by disabling itself: there is deliberately
 * no baked-in fallback list to hand back, because a fallback is a silent divergence path.
 */
export const useUnits = (): Record<string, string[]> | null =>
  useContext(MetaCtx)?.units ?? null;
export const useDriverLabels = (): Record<string, string> =>
  useContext(MetaCtx)?.driver_labels ?? {};

export const useShowEudrBadge = (): boolean =>
  useContext(MetaCtx)?.show_eudr_badge ?? false;

/**
 * The tiered-rendering surface, in the `useShowEudrBadge` shape.
 * Absent `/api/meta` (the boot window / fetch failure → null) collapses to the documented
 * defaults, so the boot window renders exactly as before.
 *
 * When `/api/meta` HAS shipped a `render_bands` table, the client VALIDATES it at load
 * (the validator runs over the fetched table on the client). ABSENT ⇒
 * defaults; INVALID ⇒ `valid: false` and the consumer must REFUSE (render nothing with
 * an explicit error) — never a silent fallback to RENDER_BAND_DEFAULTS in place of a
 * table that was present and invalid.
 */
export interface RenderBandsSurface {
  bands: RenderBand[];
  hysteresisZoom: number;
  projectionMPerPxZ0: number;
  /** false when /api/meta shipped an INVALID table — the map must REFUSE to render. */
  valid: boolean;
  /** true when the table came from /api/meta (present) vs the boot-window defaults. */
  present: boolean;
}

export const useRenderBands = (): RenderBandsSurface => {
  const meta = useContext(MetaCtx);
  const present = Array.isArray(meta?.render_bands);
  let valid = true;
  if (present) {
    try {
      validateRenderBands(meta!.render_bands!, {
        hysteresisZoom: meta?.hysteresis_zoom,
        projectionMPerPxZ0: meta?.projection_m_per_px_z0,
      });
    } catch {
      valid = false;
    }
  }
  return {
    bands: present ? meta!.render_bands! : RENDER_BAND_DEFAULTS,
    hysteresisZoom: meta?.hysteresis_zoom ?? HYSTERESIS_ZOOM_DEFAULT,
    projectionMPerPxZ0: meta?.projection_m_per_px_z0 ?? PROJECTION_M_PER_PX_Z0_DEFAULT,
    valid,
    present,
  };
};
