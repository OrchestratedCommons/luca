// SPDX-License-Identifier: Apache-2.0

import i18n from '../lib/i18n';
import type { MapLayer } from '../lib/layerRegistry';

export const baseLayers: MapLayer[] = [
  {
    id: 'pixel-sbtn',
    labelKey: 'layer.pixelSbtn',
    type: 'pixel-window',
    hue: '#177e4e',
    visible: true,
    z: 13,
    source: { kind: 'api', value: '/api/x' },
    validated: true,
    fillOpacity: 0.7,
  },
  {
    id: 'parcels',
    labelKey: 'layer.parcels',
    type: 'vector',
    hue: '#c6ec6a',
    visible: true,
    z: 20,
    source: { kind: 'api', value: '/api/y' },
    validated: true,
  },
  {
    id: 'pixel-alerts',
    labelKey: 'layer.pixelAlerts',
    type: 'pixel-window',
    hue: '#a3134f',
    visible: true,
    z: 14,
    source: { kind: 'api', value: '/api/z' },
    validated: false,
    fillOpacity: 0.8,
  },
  {
    id: 'selection',
    labelKey: 'layer.selection',
    type: 'vector',
    hue: '#ffd400',
    visible: true,
    z: 40,
    source: { kind: 'inline', value: 'selected-row-state' },
    validated: true,
  },
];

/**
 * The pre-fix control (no DomEvent guard) renders its own labels. `MapLayer.label` no longer
 * exists, so it resolves the catalog directly; the label text it produces is byte-identical to the
 * old hardcoded English, keeping this control's assertions unchanged.
 */
export const buggyLabel = (layer: MapLayer): string => i18n.t(layer.labelKey, { ns: 'map', lng: 'en' });

export const BuggyMapKeyNoGuard = ({
  layers,
  visible,
  opacity,
  onToggle,
  onOpacityChange,
}: {
  layers: MapLayer[];
  visible: Record<string, boolean>;
  opacity: Record<string, number>;
  onToggle: (id: string) => void;
  onOpacityChange: (id: string, value: number) => void;
}) => (
  <div className="map-key" role="group" aria-label="Map key">
    {[...layers].sort((a, b) => b.z - a.z).map((layer) => (
      <div key={layer.id} className="map-key-row">
        <input
          className="map-key-toggle"
          type="checkbox"
          checked={!!visible[layer.id]}
          onChange={() => onToggle(layer.id)}
          aria-label={`Toggle ${buggyLabel(layer)}`}
        />
        <span className="map-key-label">{buggyLabel(layer)}</span>
        {layer.type === 'pixel-window' && (
          <input
            className="map-key-opacity"
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round((opacity[layer.id] ?? layer.fillOpacity ?? 0.7) * 100)}
            onChange={(event) => onOpacityChange(layer.id, Number(event.target.value) / 100)}
            aria-label={`${buggyLabel(layer)} opacity`}
          />
        )}
      </div>
    ))}
  </div>
);

export const childClassSequence = (row: Element) => Array.from(row.children).map((child) => child.className);
