// SPDX-License-Identifier: Apache-2.0
//
// The quadrant derivation, all four zones. A panel opens pinned to the quadrant of the chip that opened it. The placement
// mechanism is the shared `.sheet-host` box; the quadrant is a parameter (`data-quadrant`) that MapChipBlock derives
// from the same `zones` membership that placed the chip. This is the cheap, exhaustive half of that claim: a chip in
// each of tl/tr/br/bl opens a panel carrying that zone, so a panel can never be pinned to a quadrant other than its
// chip's.

import { render, fireEvent } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import MapChipBlock, { type ChipZone } from './MapChipBlock';
import { useMapChipBlock } from './useMapChipBlock';
import type { SheetId } from './types';

const CASES: ReadonlyArray<{ zone: ChipZone; sheet: SheetId }> = [
  { zone: 'tl', sheet: 'layers' },
  { zone: 'tr', sheet: 'basemap' },
  { zone: 'br', sheet: 'style' },
  { zone: 'bl', sheet: 'clear' },
];

function Harness({ zone, sheet }: { zone: ChipZone; sheet: SheetId }) {
  const block = useMapChipBlock();
  const zones: Record<ChipZone, readonly SheetId[]> = { tl: [], tr: [], br: [], bl: [] };
  (zones as Record<ChipZone, SheetId[]>)[zone] = [sheet];
  return (
    <div className="map-content">
      <MapChipBlock
        block={block}
        zones={zones}
        sheets={[sheet]}
        renderSheet={(s) => <p data-testid="body">{s}</p>}
      />
    </div>
  );
}

describe('a chip opens its panel in its OWN quadrant', () => {
  for (const { zone, sheet } of CASES) {
    it(`${zone}: the ${sheet} chip in the ${zone} zone opens a panel with data-quadrant="${zone}"`, () => {
      const { container } = render(<Harness zone={zone} sheet={sheet} />);
      const chip = container.querySelector<HTMLElement>(`.map-chip-zone--${zone} [role="tab"]`);
      expect(chip, `the ${sheet} chip must render in the ${zone} zone`).not.toBeNull();

      // Closed: no panel at all (the pointer is null).
      expect(container.querySelector('.sheet-host')).toBeNull();

      fireEvent.click(chip!);

      const panel = container.querySelector<HTMLElement>('.sheet-host');
      expect(panel, 'clicking the chip must open its panel').not.toBeNull();
      expect(panel!.getAttribute('data-quadrant')).toBe(zone);
    });
  }
});
