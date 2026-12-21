// SPDX-License-Identifier: Apache-2.0

import { buildLayerRegistry, GRID_LAYER_IDS, type GridLayerId, type MapLayer } from './layerRegistry';
import { resolveEffectiveBasemap, type BasemapId, type NormalizedMapsLoaderConfig } from './basemaps';

/**
 * The analysis group a map belongs to: THE one carrier for "which tab's map is this". The layer list, the
 * default visibility, the basemap preference and the storage suffix of each group live here and nowhere else.
 */
export type MapGroupId = 'post2020_alerts' | 'ef';

export const DEFAULT_MAP_GROUP: MapGroupId = 'post2020_alerts';

export interface MapGroupProfile {
  /** Options handed to `buildLayerRegistry`. */
  registry: { ef?: boolean };
  /** Registry layer ids this group never shows (EF: every grid layer but its own look-back layer). */
  omitLayers: readonly string[];
  /** Per-layer visibility defaults of the group, above the registry's own `visible`. */
  defaultVisible: Record<string, boolean>;
  /** Basemaps in preference order, used only when the group has no stored basemap. */
  basemapPreference: readonly BasemapId[];
  /** Appended to every per-group pref key; '' keeps today's keys. */
  prefsSuffix: string;
  labelKey: string;
  fileTag: string;
  /** How a zoomed-out summary square of this group's flat-colour layers is sized. 'share': the square's area is the
   *  layer's exact share of the cell. 'steps': the earlier three sizes (half / three-quarter / full side). THE one
   *  switch: set 'steps' to restore the earlier look. The EF rings do not read it. */
  summarySizing: 'share' | 'steps';
}

export const MAP_GROUP_PROFILES: Record<MapGroupId, MapGroupProfile> = {
  post2020_alerts: {
    registry: {},
    omitLayers: [],
    defaultVisible: {},
    basemapPreference: ['osm'],
    prefsSuffix: '',
    labelKey: 'groups.post2020Alerts',
    fileTag: 'post-alerts',
    summarySizing: 'share',
  },
  ef: {
    registry: { ef: true },
    omitLayers: ['pixel-jrc', 'pixel-sbtn', 'pixel-tcl', 'pixel-alerts'],
    defaultVisible: { 'pixel-eftcl': true },
    basemapPreference: ['osm'],
    prefsSuffix: '.ef',
    labelKey: 'groups.ef',
    fileTag: 'ef',
    summarySizing: 'share',
  },
};

/** Does the group size its flat-colour summary squares by exact share (`summarySizing`)? */
export function groupShareSizing(group: MapGroupId): boolean {
  return MAP_GROUP_PROFILES[group].summarySizing === 'share';
}

/** The group's layer registry: the base registry with the profile's options, minus its omitted layers. */
export function groupRegistry(group: MapGroupId, parityState: string): MapLayer[] {
  const profile = MAP_GROUP_PROFILES[group];
  return buildLayerRegistry(parityState, profile.registry).filter((l) => !profile.omitLayers.includes(l.id));
}

/** The grid layer ids (`jrc`, `tcl`, ...) the group can show. */
export function groupGridIds(group: MapGroupId): GridLayerId[] {
  const profile = MAP_GROUP_PROFILES[group];
  return GRID_LAYER_IDS.filter(
    (id) => !profile.omitLayers.includes(`pixel-${id}`) && (id !== 'eftcl' || profile.registry.ef === true),
  );
}

/**
 * The visibility of the grid layers the group can NOT show: each one explicitly `false`. The map's visibility record
 * starts from this, because a layer absent from that record reads as visible to the paint (`visible[id] ?? true`): the
 * served chunks of an omitted layer (SBTN, JRC, TCL on the EF map) were drawn under the EF squares with no key line.
 */
export function groupHiddenGridVisibility(group: MapGroupId): Partial<Record<GridLayerId, boolean>> {
  const shown = groupGridIds(group);
  const out: Partial<Record<GridLayerId, boolean>> = {};
  for (const id of GRID_LAYER_IDS) if (!shown.includes(id)) out[id] = false;
  return out;
}

/** Only the served layers whose id the group can show. */
export function filterServedLayers<T extends { id: string }>(
  group: MapGroupId,
  layers: readonly T[] | undefined,
): T[] | undefined {
  if (!layers) return undefined;
  const ids = groupGridIds(group) as readonly string[];
  return layers.filter((l) => ids.includes(l.id));
}

/** The stored basemap when there is one, else the first preference the config keeps, else 'osm'. Never writes. */
export function groupBasemap(
  group: MapGroupId,
  stored: BasemapId | null,
  cfg: NormalizedMapsLoaderConfig,
): BasemapId {
  if (stored != null) return stored;
  for (const pref of MAP_GROUP_PROFILES[group].basemapPreference) {
    if (resolveEffectiveBasemap(pref, cfg) === pref) return pref;
  }
  return 'osm';
}
