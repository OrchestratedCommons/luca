// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import type { MapLayer } from '../lib/layerRegistry';
import {
  getLayerColors,
  getShowDensity as getShowDensityPref,
  getShowPixelBoundaries as getShowPixelBoundariesPref,
  getStrokeStyle,
  getThemePack,
  setLayerColor as setLayerColorPref,
  setLayerOpacity as setLayerOpacityPref,
  setLayerVisibility as setLayerVisibilityPref,
  setShowDensity as setShowDensityPref,
  setShowPixelBoundaries as setShowPixelBoundariesPref,
  setStrokeStyle as setStrokeStylePref,
  setThemePack as setThemePackPref,
} from '../lib/prefs';
import type { StrokeStyle } from '../lib/mapStrokeStyles';
import { DEFAULT_MAP_GROUP, type MapGroupId } from '../lib/mapGroups';
import { applySectionToGroupPrefs, readGroupState } from '../lib/groupState';
import type { MapKeyTemplatePatch, TemplateExtras } from '../lib/mapKeyTemplate';

/**
 * The map layer controls' state: per-layer visibility, opacity and colour, the pixel-boundary and density
 * toggles, the stroke style and theme pack, and the template apply. Every change is persisted through the same
 * prefs, so manual edits and loaded templates survive a reload alike.
 */
export function useLayerState(
  registry: MapLayer[],
  filteredRegistry: MapLayer[],
  initialLayerVisibility: Record<string, boolean> | undefined,
  onTemplateExtras: ((extras: TemplateExtras) => void) | undefined,
  group: MapGroupId = DEFAULT_MAP_GROUP,
  parityState = 'post2020_w2_validated',
) {
  const [visible, setVisible] = useState<Record<string, boolean>>(() => {
    const groupVisible = readGroupState(group, parityState).visible;
    return Object.fromEntries(
      registry.map((layer) => [layer.id, initialLayerVisibility?.[layer.id] ?? groupVisible[layer.id] ?? layer.visible]),
    );
  });
  const [layerOpacity, setLayerOpacity] = useState<Record<string, number>>(() => {
    const persisted = readGroupState(group, parityState).opacity;
    return Object.fromEntries(
      registry
        .filter((layer) => layer.type === 'pixel-window')
        .map((layer) => [layer.id, persisted[layer.id] ?? layer.fillOpacity ?? 1.0]),
    );
  });
  const [showPixelBoundaries, setShowPixelBoundaries] = useState<boolean>(() => getShowPixelBoundariesPref());
  // The pref-backed "Show density" state. It lives here, beside the paint it changes,
  // and the Map key is handed both the value and the toggle: the key cannot drift from what
  // the map draws, and the choice survives a remount through the same prefs as the rest.
  const [showDensityPref, setShowDensityState] = useState<boolean>(() => getShowDensityPref());
  const [layerColor, setLayerColor] = useState<Record<string, string>>(() => getLayerColors());
  // The Style sheet's stroke choices and quick-pick theme pack, persisted like colour.
  const [strokeStyle, setStrokeStyleState] = useState<StrokeStyle>(() => getStrokeStyle());
  const [themePack, setThemePackState] = useState<string[]>(() => getThemePack());

  useEffect(() => {
    setVisible((prev) => {
      // Preserve already-stored ids (including layers currently gated out of filteredRegistry)
      // and default only genuinely new ids on first appearance. Precedence:
      // prop override > persisted pref > registry default.
      const next: Record<string, boolean> = { ...prev };
      const persisted = readGroupState(group, parityState).visible;
      for (const layer of filteredRegistry) {
        if (!(layer.id in next)) {
          next[layer.id] = initialLayerVisibility?.[layer.id] ?? persisted[layer.id] ?? layer.visible;
        }
      }
      return next;
    });
  }, [registry, initialLayerVisibility]);

  useEffect(() => {
    setLayerOpacity((prev) => {
      const persisted = readGroupState(group, parityState).opacity;
      const next: Record<string, number> = { ...prev };
      for (const layer of registry) {
        if (layer.type !== 'pixel-window') continue;
        if (!(layer.id in next)) next[layer.id] = persisted[layer.id] ?? layer.fillOpacity ?? 1.0;
      }
      return next;
    });
  }, [registry]);

  const toggle = (id: string) => {
    setVisible((prev) => {
      const next = !prev[id];
      setLayerVisibilityPref(id, next, group);
      return { ...prev, [id]: next };
    });
  };
  const setOpacity = (id: string, value: number) => {
    setLayerOpacity((prev) => ({ ...prev, [id]: value }));
    setLayerOpacityPref(id, value, group);
  };
  const toggleShowPixelBoundaries = () => {
    setShowPixelBoundaries((prev) => {
      const next = !prev;
      setShowPixelBoundariesPref(next);
      return next;
    });
  };
  const toggleShowDensity = () => {
    setShowDensityState((prev) => {
      const next = !prev;
      setShowDensityPref(next);
      return next;
    });
  };
  const setColor = (id: string, hex: string) => {
    setLayerColor((prev) => ({ ...prev, [id]: hex }));
    setLayerColorPref(id, hex);
  };
  const setStroke = (next: StrokeStyle) => {
    setStrokeStyleState(next);
    setStrokeStylePref(next);
  };
  const setTheme = (next: string[]) => {
    setThemePackState(next);
    setThemePackPref(next);
  };

  // Bulk-apply a loaded template. It is a patch over live state: only the layer ids the
  // template carries are touched; ids absent from the template keep their current value.
  // Loaded opacity and pixel-boundary values are persisted through the same prefs as manual
  // edits, so they survive reload like manual ones.
  const applyTemplate = (patch: MapKeyTemplatePatch) => {
    setVisible((prev) => ({ ...prev, ...patch.visible }));
    // Visibility, opacity and the basemap persist to the group's own prefs through the one group-state writer.
    applySectionToGroupPrefs(patch, group, parityState);
    setLayerColor((prev) => ({ ...prev, ...patch.color }));
    for (const [id, hex] of Object.entries(patch.color)) {
      setLayerColorPref(id, hex);
    }
    setLayerOpacity((prev) => ({ ...prev, ...patch.opacity }));
    setShowPixelBoundaries(patch.showPixelBoundaries);
    setShowPixelBoundariesPref(patch.showPixelBoundaries);
    // Stroke choices only when the template carried them; the pack always (no pack in the file = the default).
    if (patch.stroke) setStroke(patch.stroke);
    setTheme(patch.theme);
    // Forward ONLY the extra dimensions the loaded template actually CARRIED. Absence never
    // becomes a value: an old-format template carries none of these, so nothing is forwarded and
    // the owning mount keeps its current basemap/temporal state (the forward-compatibility
    // contract). The mount applies them through its own setters; mounts without a handler defer
    // to prefs/record on next mount.
    if (onTemplateExtras) {
      const forwarded: TemplateExtras = {};
      if ('basemap' in patch) forwarded.basemap = patch.basemap;
      if ('lossYears' in patch) forwarded.lossYears = patch.lossYears;
      if ('alertRange' in patch) forwarded.alertRange = patch.alertRange;
      if ('imagery' in patch) forwarded.imagery = patch.imagery;
      if ('imageryB' in patch) forwarded.imageryB = patch.imageryB;
      if ('zoom' in patch) forwarded.zoom = patch.zoom;
      if (Object.keys(forwarded).length > 0) onTemplateExtras(forwarded);
    }
  };

  return {
    visible,
    layerOpacity,
    showPixelBoundaries,
    showDensityPref,
    layerColor,
    strokeStyle,
    themePack,
    toggle,
    setOpacity,
    toggleShowPixelBoundaries,
    toggleShowDensity,
    setColor,
    setStroke,
    setTheme,
    applyTemplate,
  };
}
