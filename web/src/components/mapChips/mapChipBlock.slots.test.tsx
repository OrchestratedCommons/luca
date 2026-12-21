// SPDX-License-Identifier: Apache-2.0
//
// `slots`: non-chip content by zone. `zones` can only carry `SheetId`s, so a top-left subject strip is not
// expressible through it; `leading` and `liveZoom` are the same idea already hard-coded to the bottom-left zone.
//
// The key check is about the filter, not the render: MapChipBlock drops a zone with no chip members (bottom-left
// excepted), so a top-left strip would vanish with its zone on any surface that does not offer the `config` chip.
// The companion check keeps that from passing for the wrong reason: a slotted empty zone renders, an unslotted
// empty zone still does not.

import { render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import MapChipBlock, { type ChipZone } from './MapChipBlock';
import { useMapChipBlock } from './useMapChipBlock';
import type { SheetId } from './types';

// TL deliberately holds NO chips: this fixture is the surface that does not offer `config`.
const ZONES: Readonly<Record<ChipZone, readonly SheetId[]>> = { tl: [], tr: ['style'], br: [], bl: ['layers'] };
const SHEETS: readonly SheetId[] = ['style', 'layers'];

function Harness({ slots }: { slots?: Partial<Record<ChipZone, React.ReactNode>> }) {
  const block = useMapChipBlock();
  return (
    <div className="map-content">
      <MapChipBlock
        block={block}
        zones={ZONES}
        sheets={SHEETS}
        slots={slots}
        renderSheet={(s) => <p data-testid="body">{s}</p>}
      />
    </div>
  );
}

const zoneEl = (c: HTMLElement, zone: ChipZone) => c.querySelector<HTMLElement>(`.map-chip-zone--${zone}`);

describe('MapChipBlock renders non-chip content per zone via `slots`', () => {
  it('a zone that holds a SLOT but no chip members still renders, and its slot is inside it', () => {
    const { container } = render(<Harness slots={{ tl: <span data-testid="tl-slot">subject</span> }} />);

    const tl = zoneEl(container, 'tl');
    expect(tl, 'a zone that holds a slot must render even with NO chip members').not.toBeNull();
    expect(
      tl!.querySelector('[data-testid="tl-slot"]'),
      'the slot content must render INSIDE its own zone container, not loose in the block',
    ).not.toBeNull();
  });

  it('in a zone that HAS members, the slot renders BEFORE the chips', () => {
    const { container } = render(<Harness slots={{ tr: <span data-testid="tr-slot">strip</span> }} />);

    const tr = zoneEl(container, 'tr');
    expect(tr, 'the TR zone has a member and must render').not.toBeNull();
    const slot = tr!.querySelector('[data-testid="tr-slot"]');
    const firstTab = tr!.querySelector('[role="tab"]');
    expect(slot, 'the slot must render in a zone that also has chips').not.toBeNull();
    expect(firstTab, 'the TR chip must still render alongside the slot').not.toBeNull();
    // Node.DOCUMENT_POSITION_FOLLOWING === 4: the tab FOLLOWS the slot.
    expect(
      slot!.compareDocumentPosition(firstTab!) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the slot must precede the chips, the position `leading` holds in BL',
    ).toBeTruthy();
  });

  it('a zone with neither members nor a slot still does NOT render', () => {
    const { container } = render(<Harness slots={{ tl: <span data-testid="tl-slot">subject</span> }} />);

    expect(
      zoneEl(container, 'br'),
      'an empty UNSLOTTED zone must stay absent - an empty flex box is invisible but still a box, and it would sit in '
        + 'the lane it no longer occupies',
    ).toBeNull();
  });
});
