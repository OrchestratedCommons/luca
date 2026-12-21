// SPDX-License-Identifier: Apache-2.0
//
// The measured bottom-left stack, in real Chromium, on a minimal surface (no Leaflet, no network).
//
// The standalone chip must be the element hit at its own centre. A chip mounting in the bottom-left zone (the Live zoom
// chip, once the map reports a zoom) wraps the block to another row and lifts the first row into the lane above, while
// the lane tokens are only re-published on the next animation frame (ResizeObserver -> rAF). Anything that hit-tests
// before that frame, a real click included, would land on the lowest stack-lane member instead (observed at (83, 672)
// in a 414x896 viewport). Held here deterministically: the check runs after the mutation's microtasks and before any
// animation frame can run.
//
// A lane member is positioned against its containing block, which on the list dialog is not .map-content. The lane
// token must be measured against that box, or the member sits off by the difference (-72px for the sheet host).

import { describe, it, expect } from 'vitest';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import '../../styles/MapView.css';
import MapChipBlock from './MapChipBlock';
import { useMapChipBlock } from './useMapChipBlock';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 5000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(50);
  }
  return fn();
}
const microtasks = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const CHIP = { width: '150px', height: '28px' };

/** A surface whose chip block sits in an inner positioned box ending `innerInset` px above .map-content's bottom. */
function Surface({ extraChip, innerInset }: { extraChip: boolean; innerInset: number }) {
  const block = useMapChipBlock();
  return (
    <div className="map-content" data-testid="mc" style={{ width: '220px', height: '480px', maxWidth: 'none', maxHeight: 'none' }}>
      <div data-testid="inner" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: `${innerInset}px` }}>
        <MapChipBlock
          block={block}
          zones={{ tl: [], tr: [], br: [], bl: [] }}
          sheets={[]}
          leading={<button type="button" aria-pressed="true" data-testid="lead" style={CHIP}>A</button>}
          liveZoom={extraChip ? <button type="button" aria-expanded="false" style={CHIP}>Z</button> : null}
          renderSheet={() => null}
        />
        <div
          className="map-composite-downsampled"
          data-testid="notice"
          style={{ position: 'absolute', left: '8px', width: '200px', height: '30px', bottom: 'var(--luc-zone-bl-downsampled)' }}
        />
      </div>
    </div>
  );
}

function mount(innerInset: number) {
  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '0';
  host.style.top = '0';
  document.body.appendChild(host);
  const root: Root = createRoot(host);
  flushSync(() => root.render(<Surface extraChip={false} innerInset={innerInset} />));
  return {
    host,
    root,
    rerender: (extraChip: boolean) => flushSync(() => root.render(<Surface extraChip={extraChip} innerInset={innerInset} />)),
    cleanup: () => { root.unmount(); host.remove(); },
  };
}

const q = (host: HTMLElement, id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const gapPx = (mc: HTMLElement) => parseFloat(getComputedStyle(mc).getPropertyValue('--luc-bl-stack-gap'));

describe('a chip mounting in the BL zone re-publishes the lanes BEFORE the next frame', () => {
  it('after the mount\'s microtasks, the notice sits one gap above the grown block and the first chip is hit at its centre', async () => {
    const h = mount(0);
    try {
      const mc = q(h.host, 'mc');
      const zone = h.host.querySelector<HTMLElement>('.map-chip-zone--bl')!;
      expect(await waitFor(() => mc.style.getPropertyValue('--luc-zone-bl-downsampled') !== ''), 'tokens must publish on mount').toBe(true);
      await wait(200);
      const topBefore = zone.getBoundingClientRect().top;

      h.rerender(true);
      await microtasks();

      // Positive control: the block really grew (the second chip wrapped to a new row).
      const topAfter = zone.getBoundingClientRect().top;
      expect(topAfter, `the block must grow upward when the second chip mounts (before ${topBefore}, after ${topAfter})`).toBeLessThan(topBefore - 10);

      const notice = q(h.host, 'notice').getBoundingClientRect();
      expect(Math.round(topAfter - notice.bottom), 'the notice must end one stack gap above the block, before any frame').toBe(gapPx(mc));

      const lead = q(h.host, 'lead');
      const r = lead.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      expect(hit === lead || lead.contains(hit), `the leading chip must be hit at its centre; hit ${hit?.getAttribute('data-testid') ?? hit?.className}`).toBe(true);
    } finally {
      h.cleanup();
    }
  });
});

describe('the lane tokens are measured against the members\' containing block, not .map-content', () => {
  it('with the chip block and the notice in an inner box 72px short of .map-content, the notice still sits one gap above the block', async () => {
    const h = mount(72);
    try {
      const mc = q(h.host, 'mc');
      const zone = h.host.querySelector<HTMLElement>('.map-chip-zone--bl')!;
      expect(await waitFor(() => mc.style.getPropertyValue('--luc-zone-bl-downsampled') !== ''), 'tokens must publish on mount').toBe(true);
      await wait(200);
      // Positive control: the inner box really ends short of .map-content.
      expect(Math.round(mc.getBoundingClientRect().bottom - q(h.host, 'inner').getBoundingClientRect().bottom)).toBe(72);
      const notice = q(h.host, 'notice').getBoundingClientRect();
      expect(Math.round(zone.getBoundingClientRect().top - notice.bottom), 'one stack gap between the notice and the block').toBe(gapPx(mc));
    } finally {
      h.cleanup();
    }
  });
});
