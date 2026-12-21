// SPDX-License-Identifier: Apache-2.0
//
// Text chips where the chip rows fit, glyph-only where a zone would wrap or run into its neighbour, decided in real
// Chromium on a minimal surface (no Leaflet, no network). The mode is chosen from the text-mode layout only, and glyph
// mode remembers the width it was chosen at, so a surface never flickers on its own shrink.

import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import '../../styles/MapView.css';
import { CHIP_MODE_ATTR, chipZonesNeedGlyphs, useChipMode } from './useChipMode';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 3000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(30);
  }
  return fn();
}

const NAMES = ['Analysis layers', 'Live zoom 13', 'Date periods', 'Layers'];

function Chip({ name }: { name: string }) {
  return (
    <button type="button" aria-pressed="false" aria-label={name}>
      <svg className="map-chip-icon" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor"><circle cx="8" cy="8" r="5" /></svg>
      <span className="map-chip-text">{name}</span>
    </button>
  );
}

function Harness({ width, names }: { width: number; names: string[] }) {
  // The token host is the element the hook watches; the zone is absolutely positioned inside it, as on the dialogs.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useChipMode(host);
  return (
    <div ref={setHost} className="map-content" data-testid="host" style={{ position: 'relative', width: `${width}px`, height: '300px', maxWidth: 'none', maxHeight: 'none' }}>
      <div className="map-chip-zone map-chip-zone--bl">
        {names.map((n) => <Chip key={n} name={n} />)}
      </div>
    </div>
  );
}

function mount(width: number, names = NAMES) {
  const box = document.createElement('div');
  box.style.position = 'fixed';
  box.style.left = '0';
  box.style.top = '0';
  document.body.appendChild(box);
  const root: Root = createRoot(box);
  flushSync(() => root.render(<Harness width={width} names={names} />));
  const host = () => box.querySelector<HTMLElement>('[data-testid="host"]')!;
  return {
    host,
    resize: (w: number) => flushSync(() => root.render(<Harness width={w} names={names} />)),
    cleanup: () => { root.unmount(); box.remove(); },
  };
}

describe('useChipMode: text where the chips fit, glyph-only where they would wrap', () => {
  it('a wide host keeps TEXT chips on one row', async () => {
    const m = mount(1200);
    try {
      expect(await waitFor(() => m.host().getAttribute(CHIP_MODE_ATTR) === 'text')).toBe(true);
      const zone = m.host().querySelector<HTMLElement>('.map-chip-zone')!;
      const tops = Array.from(zone.children).map((c) => (c as HTMLElement).offsetTop);
      expect(new Set(tops).size, 'one row').toBe(1);
      expect(zone.querySelector<HTMLElement>('.map-chip-text')!.getBoundingClientRect().width).toBeGreaterThan(20);
    } finally { m.cleanup(); }
  });

  it('a narrow host whose TEXT chips wrap switches to GLYPH mode, and the glyph chips then sit on one row; names stay in aria-label', async () => {
    const m = mount(300);
    try {
      expect(await waitFor(() => m.host().getAttribute(CHIP_MODE_ATTR) === 'glyph')).toBe(true);
      const zone = m.host().querySelector<HTMLElement>('.map-chip-zone')!;
      const chips = Array.from(zone.children) as HTMLElement[];
      expect(new Set(chips.map((c) => c.offsetTop)).size, 'glyph chips on one row').toBe(1);
      chips.forEach((c, i) => {
        expect(c.getAttribute('aria-label')).toBe(NAMES[i]);
        const text = c.querySelector<HTMLElement>('.map-chip-text')!;
        expect(text.getBoundingClientRect().width, 'text visually hidden').toBeLessThanOrEqual(1);
        expect(text.textContent, 'but still in the DOM').toBe(NAMES[i]);
      });
    } finally { m.cleanup(); }
  });

  it('hysteresis: glyph mode chosen at 300px stays glyph at 290px (its own shrink never flips it back), and a wide host re-tries text', async () => {
    const m = mount(300);
    try {
      expect(await waitFor(() => m.host().getAttribute(CHIP_MODE_ATTR) === 'glyph')).toBe(true);
      m.resize(290);
      await wait(150);
      expect(m.host().getAttribute(CHIP_MODE_ATTR)).toBe('glyph');
      m.resize(1200);
      expect(await waitFor(() => m.host().getAttribute(CHIP_MODE_ATTR) === 'text'), 'a wider host re-tries text').toBe(true);
    } finally { m.cleanup(); }
  });

  it('chipZonesNeedGlyphs: false for one short chip (negative control), true for the wrapping row measured in text mode', async () => {
    const one = mount(300, ['Layers']);
    try {
      expect(await waitFor(() => one.host().getAttribute(CHIP_MODE_ATTR) === 'text')).toBe(true);
      expect(chipZonesNeedGlyphs(one.host())).toBe(false);
    } finally { one.cleanup(); }
    const many = mount(300);
    try {
      expect(await waitFor(() => many.host().getAttribute(CHIP_MODE_ATTR) === 'glyph')).toBe(true);
      many.host().setAttribute(CHIP_MODE_ATTR, 'text');
      expect(chipZonesNeedGlyphs(many.host())).toBe(true);
    } finally { many.cleanup(); }
  });
});

// Hidden-first and late-zone cases.
function Harness2({ width, hiddenFirst, lateZone }: { width: number; hiddenFirst?: boolean; lateZone?: boolean }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useChipMode(host);
  return (
    <div ref={setHost} className="map-content" data-testid="host2" style={{ position: 'relative', width: `${width}px`, height: '300px', maxWidth: 'none', maxHeight: 'none' }}>
      <div className="map-chip-zone map-chip-zone--bl" style={{ paddingTop: hiddenFirst ? '6px' : undefined }}>
        {hiddenFirst && <button type="button" aria-pressed="false" aria-label="Hidden" style={{ display: 'none' }}><span className="map-chip-text">Hidden</span></button>}
        <Chip name="Layers" />
      </div>
      {lateZone && (
        <div className="map-chip-zone map-chip-zone--tr" style={{ right: '8px', top: '8px' }}>
          {['Configuration settings', 'Basemap & comparison', 'Style and colours', 'Date periods here'].map((n) => <Chip key={n} name={n} />)}
        </div>
      )}
    </div>
  );
}

function mount2(props: { width: number; hiddenFirst?: boolean; lateZone?: boolean }) {
  const box = document.createElement('div');
  box.style.position = 'fixed';
  box.style.left = '0';
  box.style.top = '0';
  document.body.appendChild(box);
  const root: Root = createRoot(box);
  flushSync(() => root.render(<Harness2 {...props} />));
  return {
    host: () => box.querySelector<HTMLElement>('[data-testid="host2"]')!,
    rerender: (next: { width: number; hiddenFirst?: boolean; lateZone?: boolean }) => flushSync(() => root.render(<Harness2 {...next} />)),
    cleanup: () => { root.unmount(); box.remove(); },
  };
}

describe('useChipMode reads only laid-out chips and notices zones that mount late', () => {
  it('a display:none chip in a padded zone is not a row, so a wide host with one visible chip stays TEXT', async () => {
    const m = mount2({ width: 1200, hiddenFirst: true });
    try {
      await waitFor(() => m.host().getAttribute(CHIP_MODE_ATTR) !== null);
      await wait(100);
      expect(m.host().getAttribute(CHIP_MODE_ATTR)).toBe('text');
      expect(chipZonesNeedGlyphs(m.host())).toBe(false);
    } finally { m.cleanup(); }
  });

  // The zone is appended outside React here: no re-render, no resize of the host, nothing else that could schedule a
  // decision. Re-rendering the harness to add the zone would also pass on an unpatched hook, so it would discriminate
  // nothing. Only an observer watching the host can notice the late zone.
  it('a zone appended after the effect ran (the list dialog Basemap chip once capabilities load) is measured: it wraps, so GLYPH', async () => {
    const m = mount2({ width: 300 });
    try {
      expect(await waitFor(() => m.host().getAttribute(CHIP_MODE_ATTR) === 'text')).toBe(true);
      const zone = document.createElement('div');
      zone.className = 'map-chip-zone map-chip-zone--tr';
      zone.style.right = '8px';
      zone.style.top = '8px';
      for (const name of ['Configuration settings', 'Basemap & comparison', 'Style and colours', 'Date periods here']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('aria-label', name);
        const span = document.createElement('span');
        span.className = 'map-chip-text';
        span.textContent = name;
        b.appendChild(span);
        zone.appendChild(b);
      }
      m.host().appendChild(zone);
      expect(await waitFor(() => m.host().getAttribute(CHIP_MODE_ATTR) === 'glyph', 1500), 'the appended zone must be decided on').toBe(true);
    } finally { m.cleanup(); }
  });
});
