// SPDX-License-Identifier: Apache-2.0
//
// Surface-scoped stable DOM id. `uid` is the SAME sanitizeId(useId()) value the owning surface mints
// for panelId — one useId() per SURFACE, never one per component. One id per sheet PER SURFACE; two
// co-mounted surfaces must never collide. The id is what the tablist's aria-owns string is built from
// and what the sheet's aria-labelledby back-reference needs (a ref cannot supply a stable string id).

import type { SheetId } from './types';

export function chipTabId(uid: string, sheet: SheetId): string {
  return `${uid}-chiptab-${sheet}`;
}
