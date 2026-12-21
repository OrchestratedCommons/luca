// SPDX-License-Identifier: Apache-2.0
//
// The settled zone -> sheet membership (placement), one declaration for every chip surface. Order within a zone is
// MAP_CHIP_ORDER (inCanonicalOrder); a surface renders only the chips it offers (MapChipBlock `sheets`).

import type { SheetId } from './types';
import type { ChipZone } from './MapChipBlock';

// This is the ONE declaration every map surface reads, so a placement change moves whole rows between
// corners on every surface at once:
//   TL  Layers, Date periods, Datasets, Clear   (the working controls, read left to right)
//   TR  Basemap & comparison only               (the one chip whose subject is the imagery itself)
//   BR  Style, then Configuration               (the two look-and-key controls, out of the reading path)
//   BL  NO sheet chips                          (the analysis-layers toggle, the resolution chip and the zoom chip are
//                                                SLOTS — `leading`/`liveZoom` — never `SheetId`s, and they stay put)
// BR is kept as a KEY (it may have empty membership) so the zone names stay fixed vocabulary.
export const CHIP_ZONES: Readonly<Record<ChipZone, readonly SheetId[]>> = {
  tl: ['layers', 'time', 'datasets', 'clear'],
  tr: ['basemap'],
  br: ['style', 'config'],
  bl: [],
};
