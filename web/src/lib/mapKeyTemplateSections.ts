// SPDX-License-Identifier: Apache-2.0
//
// One .mpky (v1) holds one or several analysis groups' settings. The TOP LEVEL is the Post-2020 & Alerts section
// (and the shared look); every other covered group has a body under `sections`, a subset {visible, opacity,
// basemap?}. `covers` names the groups the file holds. A file with neither is the old shape: its top level is ONE
// group's section, told apart by `'pixel-eftcl' in visible`. This module owns the two fields and the ONE reader
// (`templateSections`); the validators are mapKeyTemplate's own, not copies. No copy literals: codes only.

import type { BasemapId } from './basemaps';
import { DEFAULT_MAP_GROUP, MAP_GROUP_PROFILES, type MapGroupId } from './mapGroups';
import { isValidBasemap, isValidOpacity, isValidVisible, type MapKeyTemplateFile } from './mapKeyTemplate';

/** What a file holds for one group. */
export interface GroupSection {
  visible: Record<string, boolean>;
  opacity: Record<string, number>;
  basemap?: BasemapId;
}

/** The sections of every covered group other than the top-level (Post) one. */
export type TemplateSections = Partial<Record<MapGroupId, GroupSection>>;

export type SectionsRejectCode = 'covers-invalid' | 'sections-invalid';

export type ParseSectionsResult =
  | { ok: true; covers?: MapGroupId[]; sections?: TemplateSections }
  | { ok: false; code: SectionsRejectCode };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isGroupId = (v: unknown): v is MapGroupId => typeof v === 'string' && Object.prototype.hasOwnProperty.call(MAP_GROUP_PROFILES, v);

function parseBody(body: unknown): GroupSection | null {
  if (!isRecord(body) || !isValidVisible(body.visible) || !isValidOpacity(body.opacity)) return null;
  const out: GroupSection = { visible: body.visible, opacity: body.opacity };
  if ('basemap' in body) {
    if (!isValidBasemap(body.basemap)) return null;
    out.basemap = body.basemap;
  }
  return out;
}

/** Validates `covers` and `sections` of a parsed file. Neither present = the old shape (ok, nothing carried). */
export function parseSections(parsed: Record<string, unknown>): ParseSectionsResult {
  const hasCovers = 'covers' in parsed;
  const hasSections = 'sections' in parsed;
  if (!hasCovers && !hasSections) return { ok: true };
  if (!hasCovers) return { ok: false, code: 'sections-invalid' };
  const raw = parsed.covers;
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every(isGroupId) || new Set(raw).size !== raw.length) {
    return { ok: false, code: 'covers-invalid' };
  }
  const covers: MapGroupId[] = [...raw];
  const bodies = hasSections ? parsed.sections : {};
  if (!isRecord(bodies)) return { ok: false, code: 'sections-invalid' };
  const others = covers.filter((g) => g !== DEFAULT_MAP_GROUP);
  // Every key of `sections` is a covered group other than the top-level one.
  if (!Object.keys(bodies).every((k) => (others as string[]).includes(k))) return { ok: false, code: 'sections-invalid' };
  const sections: TemplateSections = {};
  for (const group of others) {
    if (!(group in bodies)) return { ok: false, code: 'covers-invalid' };
    const body = parseBody(bodies[group]);
    if (body === null) return { ok: false, code: 'sections-invalid' };
    sections[group] = body;
  }
  // A file without the Post group has nothing of its own at the top level: its shared Post fields stay empty.
  if (!covers.includes(DEFAULT_MAP_GROUP)) {
    const v = parsed.visible;
    const o = parsed.opacity;
    const topEmpty = isRecord(v) && Object.keys(v).length === 0 && isRecord(o) && Object.keys(o).length === 0;
    if (!topEmpty || ['basemap', 'lossYears', 'alertRange'].some((k) => k in parsed)) {
      return { ok: false, code: 'covers-invalid' };
    }
  }
  return { ok: true, covers, sections };
}

/** THE one reader: the section each covered group has in the file. */
export function templateSections(
  t: Pick<MapKeyTemplateFile, 'visible' | 'opacity' | 'basemap' | 'covers' | 'sections'>,
): TemplateSections {
  const top: GroupSection = { visible: t.visible, opacity: t.opacity };
  if (t.basemap !== undefined) top.basemap = t.basemap;
  if (!t.covers) return 'pixel-eftcl' in t.visible ? { ef: top } : { [DEFAULT_MAP_GROUP]: top };
  const out: TemplateSections = {};
  for (const g of t.covers) {
    const s = g === DEFAULT_MAP_GROUP ? top : t.sections?.[g];
    if (s) out[g] = s;
  }
  return out;
}

/** The groups a file covers, in profile order. */
export function coveredGroups(t: Parameters<typeof templateSections>[0]): MapGroupId[] {
  const s = templateSections(t);
  return (Object.keys(MAP_GROUP_PROFILES) as MapGroupId[]).filter((g) => s[g] !== undefined);
}
