// SPDX-License-Identifier: Apache-2.0

export type LayerType = 'vector' | 'pixel-window' | 'tile-service';

export type LayerSource = {
  kind: 'api' | 'data-uri' | 'inline';
  value: string;
};

/**
 * The registry carries the i18n KEY, never English. The English text lives
 * once, in `src/locales/en/map.json`; `MapKey` (useTranslation('map')) resolves
 * `labelKey` there. Guarded by `src/test/i18nRegistrySingleSource.test.ts`.
 */
export type MapLayerLabelKey =
  | 'layer.pixelJrc'
  | 'layer.pixelSbtn'
  | 'layer.pixelAlerts'
  | 'layer.pixelTcl'
  | 'layer.pixelEftcl'
  | 'layer.parcels'
  | 'layer.selection';

export interface MapLayer {
  id: string;
  /** Key in the `map` namespace — the ns is fixed by MapKey's useTranslation('map'). */
  labelKey: MapLayerLabelKey;
  type: LayerType;
  hue: string;
  visible: boolean;
  z: number;
  keyOrder?: number;
  source: LayerSource;
  validated: boolean;
  geometryKind?: 'fill' | 'stroke' | 'points';
  fillOpacity?: number;
  strokeWidth?: number;
  glow?: boolean;
  renderZ?: number;
}

const FORBIDDEN_HOST_SUBSTR = ['tiles.globalforestwatch.org', 'eoapi', 'globalforestwatch.org'];

// 'production' (alerts first-class) is admitted; mirrors app.core.datasets.ALERTS_VALIDATED_STATES.
export const ALERTS_VALIDATED_STATES = new Set<string>(['alerts_validated', 'production']);

export function isAlertLayer(layerId: string): boolean {
  return layerId === 'alerts';
}

export function isLayerValidated(layerId: string, parityState: string): boolean {
  if (!isAlertLayer(layerId)) return true;
  return ALERTS_VALIDATED_STATES.has(parityState);
}

function isRelativePath(value: string): boolean {
  if (value.startsWith('//')) return false; // protocol-relative external host bypass guard
  return value.startsWith('/') || value.startsWith('./') || value.startsWith('../');
}

export function assertSelfContainedSource(src: LayerSource): void {
  const value = src.value.trim();

  if (src.kind === 'inline') return;

  if (src.kind === 'data-uri') {
    if (!value.startsWith('data:')) throw new Error(`Non-data URI source: ${value}`);
    return;
  }

  if (isRelativePath(value)) return;

  let parsed: URL;
  try {
    parsed = new URL(value, 'http://app.local');
  } catch {
    throw new Error(`Invalid source URL: ${value}`);
  }

  const host = parsed.host.toLowerCase();
  if (FORBIDDEN_HOST_SUBSTR.some((s) => host.includes(s))) {
    throw new Error(`Forbidden external host in source: ${host}`);
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    const appOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://app.local';
    const app = new URL(appOrigin);
    if (parsed.origin !== app.origin) {
      throw new Error(`External host not allowed for self-contained layer: ${parsed.origin}`);
    }
  }
}

/** The grid layers in PAINT order, bottom to top: the map key read from the bottom up
 *  (registry `z` ascending: JRC 12, SBTN 13, Alerts 14, TCL 15, then the EF look-back layer 16 when offered). Every painter, the cell
 *  readout's top layer and the PDF read this one array, so a layer higher in the key always
 *  paints over a lower one (layerRegistry.stackOrder.test.ts pins it to the registry). */
export const GRID_LAYER_IDS = ['jrc', 'sbtn', 'alerts', 'tcl', 'eftcl'] as const;
export type GridLayerId = typeof GRID_LAYER_IDS[number];
/** The grid layers top-down, like the map key; lists shown to the user (Datasets lines, cell readout) read top-down like the map key. */
export const GRID_KEY_ORDER: readonly GridLayerId[] = [...GRID_LAYER_IDS].reverse();

/**
 * THE single source of the DEFAULT layer colour palette consumed by
 * BOTH paint paths (the in-app maps and the PDF). Never declare a layer's default
 * hex anywhere else — tests assert equality against these constants, and a second
 * declaration is a consolidation defect at birth. The hex VALUES originate in the
 * locked tokens.css registry (--luc-data-* / --luc-selection); this module is the
 * TS consumable per-layer assignment that tests can import and compare.
 */
export const LAYER_HUE = {
  jrc: '#6366f1', // --luc-data-jrc
  sbtn: '#177e4e', // --luc-data-sbtn
  alerts: '#c92a6d', // --luc-data-alert-highest (the Alerts "highest" anchor)
  tcl: '#ff1db4', // --luc-data-tcl
  eftcl: '#e8590c', // --luc-data-eftcl (Tree Cover Loss counted for emissions)
  parcels: '#c6ec6a', // --luc-data-parcels
  selection: '#ffd400', // --luc-selection
} as const;

/**
 * The DEFAULT Alerts confidence colours that are NOT a
 * layer hue: the native "high" tint and the coarse-tier density colour. Declared ONCE,
 * here beside LAYER_HUE, and carried by tokens.css (--luc-data-alert-high /
 * --luc-data-alert-density); the map, the key and the square-size mark read these.
 * A CUSTOM Alerts colour does NOT use them: its high stays the 0.5 white mix and its
 * coarse stays the custom colour itself (compositeGrid.ts).
 */
export const ALERTS_HIGH_HUE = '#dc6699'; // --luc-data-alert-high
export const ALERTS_DENSITY_HUE = '#cf2f74'; // --luc-data-alert-density

/** True when `hue` is the DEFAULT Alerts layer colour, case-insensitively (a
 *  custom colour equal to the default, in any case, counts as the default). The
 *  discriminator the paint rules use to choose the explicit default high/density
 *  constants over derivation. */
export const isDefaultAlertsHue = (hue: string): boolean =>
  typeof hue === 'string' && hue.toLowerCase() === LAYER_HUE.alerts.toLowerCase();

/** The polygon-boundary stroke colour, owned here so the in-app maps
 *  and the PDF show the SAME boundary. `LAYER_HUE` is the zarr-palette half
 *  of the styling source. */
export const POLYGON_BOUNDARY_COLOR = LAYER_HUE.parcels;

/** The layers whose pixels are loss (a cell reads "loss", not "present"). One predicate. */
export const isLossLayer = (id: string): boolean => id === 'tcl' || id === 'eftcl';

export const isGridLayerId = (s: string): s is GridLayerId =>
  (GRID_LAYER_IDS as readonly string[]).includes(s);

export const gridLayerIdOf = (registryId: string): GridLayerId => {
  const id = registryId.replace(/^pixel-/, '');
  if (!isGridLayerId(id)) {
    throw new Error(
      `layerRegistry: '${registryId}' does not map to a known grid layer id (${GRID_LAYER_IDS.join('|')})`,
    );
  }
  return id;
};

export const registryIdOfGrid = (gridId: string): string => `pixel-${gridId}`;

export const GRID_PANE_Z = 12;

/** `opts.ef` adds the EF look-back layer row; without it the registry is the one every other tab gets. */
export function buildLayerRegistry(parityState: string, opts?: { ef?: boolean }): MapLayer[] {
  const layers: MapLayer[] = [
    {
      id: 'pixel-jrc',
      labelKey: 'layer.pixelJrc',
      type: 'pixel-window',
      hue: LAYER_HUE.jrc,
      visible: true,
      z: 12,
      source: { kind: 'api', value: '/api/lists/:list_id/locations/:loc_id/render' },
      validated: true,
      geometryKind: 'fill',
      fillOpacity: 1.0,
    },
    {
      id: 'pixel-sbtn',
      labelKey: 'layer.pixelSbtn',
      type: 'pixel-window',
      hue: LAYER_HUE.sbtn,
      visible: true,
      z: 13,
      source: { kind: 'api', value: '/api/lists/:list_id/locations/:loc_id/render' },
      validated: true,
      geometryKind: 'fill',
      fillOpacity: 1.0,
    },
    {
      id: 'pixel-alerts',
      labelKey: 'layer.pixelAlerts',
      type: 'pixel-window',
      hue: LAYER_HUE.alerts,
      visible: true,
      z: 14,
      source: { kind: 'api', value: '/api/lists/:list_id/locations/:loc_id/render' },
      validated: isLayerValidated('alerts', parityState),
      geometryKind: 'fill',
      fillOpacity: 1.0,
    },
    {
      id: 'pixel-tcl',
      labelKey: 'layer.pixelTcl',
      type: 'pixel-window',
      hue: LAYER_HUE.tcl,
      visible: true,
      z: 15,
      source: { kind: 'api', value: '/api/lists/:list_id/locations/:loc_id/render' },
      validated: true,
      geometryKind: 'fill',
      fillOpacity: 1.0,
    },
    ...(opts?.ef
      ? [{
          id: 'pixel-eftcl',
          labelKey: 'layer.pixelEftcl' as const,
          type: 'pixel-window' as const,
          hue: LAYER_HUE.eftcl,
          visible: true,
          z: 16,
          source: { kind: 'api' as const, value: '/api/lists/:list_id/locations/:loc_id/render' },
          validated: true,
          geometryKind: 'fill' as const,
          fillOpacity: 1.0,
        }]
      : []),
    {
      id: 'parcels',
      labelKey: 'layer.parcels',
      type: 'vector',
      hue: LAYER_HUE.parcels,
      visible: true,
      z: 20,
      keyOrder: 5,
      source: { kind: 'api', value: '/api/lists/:list_id/overlays/polygons' },
      validated: true,
      geometryKind: 'stroke',
      strokeWidth: 2,
    },
    {
      id: 'selection',
      labelKey: 'layer.selection',
      type: 'vector',
      hue: LAYER_HUE.selection,
      visible: true,
      z: 40,
      keyOrder: 7,
      renderZ: 19,
      source: { kind: 'inline', value: 'selected-row-state' },
      validated: true,
      geometryKind: 'stroke',
      strokeWidth: 4,
      glow: true,
    },
  ];

  layers.forEach((layer) => assertSelfContainedSource(layer.source));
  return layers;
}
