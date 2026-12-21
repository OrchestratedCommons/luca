// SPDX-License-Identifier: Apache-2.0

import { groupRegistry, MAP_GROUP_PROFILES, type MapGroupId } from './mapGroups';
import {
  getLayerOpacities,
  getLayerVisibilities,
  getStoredMapLayer,
  setLayerOpacity,
  setLayerVisibility,
  setMapLayer,
  type MapLayer,
} from './prefs';
import { resolveTemplatePatch, type MapKeyTemplateFile } from './mapKeyTemplate';

export interface GroupState {
  visible: Record<string, boolean>;
  opacity: Record<string, number>;
  /** The group's stored basemap; absent when none was chosen (the default is resolved against the config). */
  basemap?: MapLayer;
}

/** A group's layer state: group prefs > profile defaults > registry. The prop override is the caller's. */
export function readGroupState(group: MapGroupId, parityState: string): GroupState {
  const profile = MAP_GROUP_PROFILES[group];
  const registry = groupRegistry(group, parityState);
  const prefsVisible = getLayerVisibilities(group);
  const prefsOpacity = getLayerOpacities(group);
  const visible: Record<string, boolean> = {};
  const opacity: Record<string, number> = {};
  for (const l of registry) {
    visible[l.id] = prefsVisible[l.id] ?? profile.defaultVisible[l.id] ?? l.visible;
    if (l.type === 'pixel-window') opacity[l.id] = prefsOpacity[l.id] ?? l.fillOpacity ?? 1.0;
  }
  const basemap = getStoredMapLayer(group);
  return basemap ? { visible, opacity, basemap } : { visible, opacity };
}

/** Persists a saved section's layer visibility, opacity and basemap to the group's prefs, over the group's ids. */
export function applySectionToGroupPrefs(
  section: Pick<MapKeyTemplateFile, 'visible' | 'opacity' | 'showPixelBoundaries' | 'theme' | 'basemap'>,
  group: MapGroupId,
  parityState: string,
): void {
  const registry = groupRegistry(group, parityState);
  const ids = registry.map((l) => l.id);
  const opacityIds = registry.filter((l) => l.type === 'pixel-window').map((l) => l.id);
  const patch = resolveTemplatePatch(section, ids, opacityIds, []);
  for (const [id, v] of Object.entries(patch.visible)) setLayerVisibility(id, v, group);
  for (const [id, v] of Object.entries(patch.opacity)) setLayerOpacity(id, v, group);
  if (patch.basemap !== undefined) setMapLayer(patch.basemap, group);
}
