// SPDX-License-Identifier: Apache-2.0
//
// Apply a saved configuration: each covered group's section goes to ITS OWN group. The mounted group's section takes
// today's path (resolveTemplatePatch -> onLoad); every other covered group's section is written to that group's prefs
// (applySectionToGroupPrefs); the pointer of EVERY covered group is set to the entry's name. This module is the one
// writer of the pointers (cleared only by delete): applying, marking a just-saved configuration as the one in use, and
// following a rename. A file that does not cover the mounted group applies nothing to this map.

import { applySectionToGroupPrefs } from './groupState';
import type { MapGroupId } from './mapGroups';
import { resolveTemplatePatch, type MapKeyTemplateFile, type MapKeyTemplatePatch } from './mapKeyTemplate';
import { coveredGroups, templateSections, type GroupSection } from './mapKeyTemplateSections';
import { MAP_GROUP_PROFILES } from './mapGroups';
import { getActiveMapKeyTemplate, setActiveMapKeyTemplate, type ActiveMapKeyTemplate } from './prefs';
import type { SavedMapKeyTemplate } from './savedMapKeyTemplates';

/** The layer-id sets the owning mount supplies; `resolveTemplatePatch` needs all three. */
export interface ApplySavedTemplateIds {
  layerIds: string[];
  opacityLayerIds: string[];
  colorLayerIds: string[];
}

/** The payload as seen by one group's map: its own section over the shared look. */
function templateFor(payload: MapKeyTemplateFile, group: MapGroupId, section: GroupSection): MapKeyTemplateFile {
  // Old shape, or the top-level group: the payload already IS this group's file.
  if (!payload.covers || payload.sections?.[group] === undefined) return payload;
  const { lossYears: _y, alertRange: _r, basemap: _b, ...shared } = payload;
  void _y; void _r; void _b;
  return { ...shared, visible: section.visible, opacity: section.opacity, ...(section.basemap ? { basemap: section.basemap } : {}) };
}

export function applyConfiguration(
  entry: SavedMapKeyTemplate,
  mountedGroup: MapGroupId,
  onLoad: (patch: MapKeyTemplatePatch) => void,
  ids: ApplySavedTemplateIds,
  parityState: string,
): MapGroupId[] {
  const { payload } = entry;
  const sections = templateSections(payload);
  const covered = coveredGroups(payload);
  for (const group of covered) {
    const section = sections[group];
    if (!section) continue;
    if (group === mountedGroup) {
      const own = templateFor(payload, group, section);
      onLoad(resolveTemplatePatch(own, ids.layerIds, ids.opacityLayerIds, ids.colorLayerIds));
    } else {
      applySectionToGroupPrefs({ ...section, showPixelBoundaries: payload.showPixelBoundaries }, group, parityState);
    }
    setActiveMapKeyTemplate(pointerRecord(entry, group, section), group);
  }
  return covered;
}

/** The pointer record a group keeps for an entry. */
function pointerRecord(entry: SavedMapKeyTemplate, group: MapGroupId, section: GroupSection): ActiveMapKeyTemplate {
  const { payload } = entry;
  const rec: ActiveMapKeyTemplate = { name: entry.name };
  // Post keeps basemap/lossYears/alertRange as today (top level); another group gets its own basemap.
  const src = group === 'post2020_alerts' || !payload.covers ? payload : section;
  if (src.basemap !== undefined) rec.basemap = src.basemap;
  if (group === 'post2020_alerts') {
    if ('lossYears' in payload) rec.lossYears = payload.lossYears;
    if ('alertRange' in payload) rec.alertRange = payload.alertRange;
  }
  return rec;
}

/** A configuration just SAVED from the maps as they are is the one in use on every map it covers. Nothing is applied:
 *  the maps already show what was saved. Returns the groups it covers. */
export function markConfigurationInUse(entry: SavedMapKeyTemplate): MapGroupId[] {
  const sections = templateSections(entry.payload);
  const covered = coveredGroups(entry.payload);
  for (const group of covered) {
    const section = sections[group];
    if (section) setActiveMapKeyTemplate(pointerRecord(entry, group, section), group);
  }
  return covered;
}

/** A renamed configuration stays in use wherever it was: every pointer naming the old name follows the file. */
export function renameConfigurationInUse(name: string, newName: string): void {
  for (const group of Object.keys(MAP_GROUP_PROFILES) as MapGroupId[]) {
    const rec = getActiveMapKeyTemplate(group);
    if (rec?.name === name) setActiveMapKeyTemplate({ ...rec, name: newName }, group);
  }
}
