// SPDX-License-Identifier: Apache-2.0
//
// "Unsaved changes": which of a saved configuration's groups (and its look) no longer match what the map remembers.
// DERIVED on every read, never stored: there is no dirty flag to forget to clear. A group differs iff applying its saved
// section (the same `resolveTemplatePatch` a load uses) would change visibility, opacity or basemap; a field the file
// does not carry is never a difference. Zoom, imagery and date ranges are not compared.

import { groupRegistry, MAP_GROUP_PROFILES, type MapGroupId } from './mapGroups';
import { readGroupState, type GroupState } from './groupState';
import { resolveTemplatePatch } from './mapKeyTemplate';
import { templateSections } from './mapKeyTemplateSections';
import { getLayerColors, getShowPixelBoundaries, getStrokeStyle, getThemePack } from './prefs';
import type { StrokeStyle } from './mapStrokeStyles';
import type { SavedMapKeyTemplate } from './savedMapKeyTemplates';

export interface LookState {
  color: Record<string, string>;
  stroke: StrokeStyle;
  theme: readonly string[];
  showPixelBoundaries: boolean;
}

/** What the map remembers. Injected so a test can say exactly what is remembered. */
export interface DriftReader {
  group(group: MapGroupId): GroupState;
  look(): LookState;
}

export type DriftPart = MapGroupId | 'look';

export function prefsDriftReader(parityState: string): DriftReader {
  return {
    group: (g) => readGroupState(g, parityState),
    look: () => ({
      color: getLayerColors(),
      stroke: getStrokeStyle(),
      theme: getThemePack(),
      showPixelBoundaries: getShowPixelBoundaries(),
    }),
  };
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export function configurationDrift(entry: SavedMapKeyTemplate, read: DriftReader, parityState: string): DriftPart[] {
  const { payload } = entry;
  const out: DriftPart[] = [];
  const sections = templateSections(payload);
  for (const g of Object.keys(MAP_GROUP_PROFILES) as MapGroupId[]) {
    const section = sections[g];
    if (!section) continue;
    const registry = groupRegistry(g, parityState);
    const ids = registry.map((l) => l.id);
    const opacityIds = registry.filter((l) => l.type === 'pixel-window').map((l) => l.id);
    const patch = resolveTemplatePatch(
      { ...payload, visible: section.visible, opacity: section.opacity, ...(section.basemap ? { basemap: section.basemap } : { basemap: undefined }) },
      ids,
      opacityIds,
      [],
    );
    const now = read.group(g);
    const basemapNow = now.basemap ?? MAP_GROUP_PROFILES[g].basemapPreference[0];
    const differs =
      Object.entries(patch.visible).some(([id, v]) => now.visible[id] !== v) ||
      Object.entries(patch.opacity).some(([id, v]) => now.opacity[id] !== v) ||
      (section.basemap !== undefined && patch.basemap !== basemapNow);
    if (differs) out.push(g);
  }
  const look = read.look();
  const lookDiffers =
    look.showPixelBoundaries !== payload.showPixelBoundaries ||
    Object.entries(payload.color ?? {}).some(([id, hex]) => look.color[id] !== undefined && look.color[id] !== hex.toLowerCase()) ||
    (payload.stroke !== undefined &&
      (look.stroke.boundaryWidth !== payload.stroke.boundaryWidth ||
        look.stroke.haloWidth !== payload.stroke.haloWidth ||
        look.stroke.haloOpacity !== payload.stroke.haloOpacity)) ||
    (payload.theme !== undefined && !sameList(look.theme, payload.theme.map((h) => h.toLowerCase())));
  if (lookDiffers) out.push('look');
  return out;
}
