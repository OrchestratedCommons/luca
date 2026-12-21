// SPDX-License-Identifier: Apache-2.0
//
// The apply path for a saved map-key configuration, shared so a second surface can switch configs without becoming
// a second writer.
//
// `setActiveMapKeyTemplate` has exactly two production callers, both inside MapKeyTemplateBar (the file-load path and
// `applySaved`): a switch strip that built the record itself would be a third writer of one app-global pointer. Keeping
// this function shared makes the strip a caller, not a writer.
//
// Extracted verbatim from MapKeyTemplateBar's `applySaved`, minus its two bar-local UI effects (`setFilename`,
// `setErrorKey`), which belong to the bar's own surface and not to the act of applying.

import type { MapGroupId } from './mapGroups';
import type { MapKeyTemplatePatch } from './mapKeyTemplate';
import { applyConfiguration, type ApplySavedTemplateIds } from './applyConfiguration';
import type { SavedMapKeyTemplate } from './savedMapKeyTemplates';

export type { ApplySavedTemplateIds };

/**
 * Apply a saved configuration through `applyConfiguration`: each covered group's section to its own group, the
 * pointer of every covered group set. Returns the groups it set.
 */
export function applySavedTemplate(
  entry: SavedMapKeyTemplate,
  onLoad: (patch: MapKeyTemplatePatch) => void,
  ids: ApplySavedTemplateIds,
  group: MapGroupId,
  parityState: string,
): MapGroupId[] {
  return applyConfiguration(entry, group, onLoad, ids, parityState);
}
