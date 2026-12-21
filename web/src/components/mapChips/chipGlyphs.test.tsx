// SPDX-License-Identifier: Apache-2.0
//
// Chip glyphs: glyph plus text when screen space permits, otherwise glyph only with the chip name (by language) in
// ARIA for screen-reader users. The imagery date lives on the Basemap & comparison chip only, in its accessible
// name, and always in the sheet header.
// jsdom: structure and names only. Whether a surface chooses glyph mode is layout, witnessed in useChipMode.browser.test.tsx.

import { fireEvent, render } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import type { MutableRefObject } from 'react';
import i18n from '../../lib/i18n';
import MapChipTab from './MapChipTab';
import { MAP_CHIP_ORDER } from './mapChipOrder';
import { ChipIcon, CHIP_ICON_NAMES } from './chipIcons';
import AnalysisLayersToggleChip from '../AnalysisLayersToggleChip';
import { SheetHost } from '../sheetHost';
import type { SheetId } from './types';

const mt = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...(opts ?? {}) }) as string;
const refs = (): MutableRefObject<Record<SheetId, HTMLButtonElement | null>> => ({
  current: { config: null, datasets: null, basemap: null, style: null, time: null, layers: null, clear: null },
});
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;

function renderTab(sheet: SheetId, detail?: string) {
  return render(
    <div className="map-chip-zone">
      <MapChipTab sheet={sheet} uid="u" tabRefs={refs()} activeSheet={null} focusedSheet={undefined}
        onSheetChange={() => {}} onFocusedSheetChange={() => {}} detail={detail} />
    </div>,
  );
}

afterEach(async () => { await i18n.changeLanguage('en'); });

/** The label the chip's floating hint shows on hover (portalled to <body>, so read from the document). */
function hintText(button: HTMLElement): string {
  fireEvent.pointerEnter(button);
  const hint = document.querySelector('.floating-hint.map-control-hint');
  const text = hint?.textContent ?? '';
  fireEvent.pointerLeave(button);
  return text;
}

describe('chip glyphs', () => {
  it('every chip renders ONE aria-hidden, non-focusable SVG glyph and its localized name in a text span; the accessible name is the name', () => {
    for (const sheet of MAP_CHIP_ORDER) {
      const { container, unmount } = renderTab(sheet);
      const button = container.querySelector('button')!;
      const icons = button.querySelectorAll('svg.map-chip-icon');
      expect(icons, `${sheet}: one glyph`).toHaveLength(1);
      expect(icons[0].getAttribute('aria-hidden')).toBe('true');
      expect(icons[0].getAttribute('focusable')).toBe('false');
      expect(button.querySelector('.map-chip-text')?.textContent).toBe(mt(`chips.${sheet}`));
      expect(button.getAttribute('aria-label')).toBe(mt(`chips.${sheet}`));
      // The hover/focus hint carries the SAME label, through the shared floating hint (a native
      // `title` was what the browser drew squeezed and clipped at the map's right edge).
      expect(hintText(button)).toBe(mt(`chips.${sheet}`));
      // The glyph adds no text: the chip's text is still exactly its name (other tests read textContent).
      expect((button.textContent ?? '').trim()).toBe(mt(`chips.${sheet}`));
      unmount();
    }
  });

  it('the glyph set covers every chip plus the two BL chips, each drawn from paths (no text, no emoji, no colour fill)', () => {
    for (const name of [...MAP_CHIP_ORDER, 'analysisLayers', 'liveZoom'] as const) {
      expect(CHIP_ICON_NAMES).toContain(name);
      const { container, unmount } = render(<ChipIcon name={name} />);
      const svg = container.querySelector('svg')!;
      expect(svg.children.length, `${name} draws something`).toBeGreaterThan(0);
      expect(svg.textContent).toBe('');
      expect(svg.getAttribute('stroke')).toBe('currentColor');
      expect(svg.getAttribute('fill')).toBe('none');
      unmount();
    }
  });

  it('Analysis layers keeps its exact text and name beside the glyph', () => {
    const { container } = render(<div className="map-chip-zone"><AnalysisLayersToggleChip checked={false} onChange={() => {}} /></div>);
    const chip = container.querySelector('.zarr-master-chip')!;
    expect(chip.querySelector('svg.map-chip-icon[aria-hidden="true"]')).not.toBeNull();
    expect(chip.textContent).toBe(mt('key.zarrMaster.label'));
    expect(chip.getAttribute('aria-label')).toBe(mt('key.zarrMaster.label'));
  });

  it('no chip DOM carries an emoji or pictographic code point (a capture browser without an emoji font draws tofu a gate would pass)', () => {
    for (const sheet of MAP_CHIP_ORDER) {
      const { container, unmount } = renderTab(sheet, sheet === 'basemap' ? '2024-06' : undefined);
      expect(PICTOGRAPHIC.test(container.innerHTML), sheet).toBe(false);
      unmount();
    }
  });

  it('Spanish: the glyph-only accessible name is the Spanish chip name', async () => {
    await i18n.changeLanguage('es');
    const { container } = renderTab('layers');
    expect(container.querySelector('button')!.getAttribute('aria-label')).toBe(mt('chips.layers'));
    expect(mt('chips.layers')).not.toBe(i18n.t('chips.layers', { ns: 'map', lng: 'en' }));
  });
});

describe('the imagery date on the Basemap & comparison chip and in its sheet header', () => {
  it('with a date, the Basemap chip names it: accessible name, hover hint and text all carry name and date', () => {
    const { container } = renderTab('basemap', '2024-06');
    const button = container.querySelector('button')!;
    const named = mt('chips.withDetail', { name: mt('chips.basemap'), detail: '2024-06' });
    expect(named).toContain('2024-06');
    expect(named).toContain(mt('chips.basemap'));
    expect(button.getAttribute('aria-label')).toBe(named);
    expect(hintText(button)).toBe(named);
    expect(button.querySelector('.map-chip-text')?.textContent).toBe(named);
  });

  it('negative control: without a date the Basemap chip is exactly its name', () => {
    const { container } = renderTab('basemap');
    expect(container.querySelector('button')!.getAttribute('aria-label')).toBe(mt('chips.basemap'));
  });

  it('the sheet header always shows the date beside the title', () => {
    const { container } = render(
      <SheetHost activeSheet="basemap" panelId="p" onSheetChange={() => {}} titleDetail="2023-06 │ 2024-06"><p>body</p></SheetHost>,
    );
    const title = container.querySelector('.sheet-host__title')!;
    expect(title.textContent).toContain(mt('chips.basemap'));
    expect(title.querySelector('.sheet-host__title-detail')?.textContent).toBe('2023-06 │ 2024-06');
    // The heading's text once ran the name into the date ('comparison2023-06'); a screen reader reads the text, not the margin.
    expect((title.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe(`${mt('chips.basemap')} 2023-06 │ 2024-06`);
  });

  it('negative control: no titleDetail, no detail element', () => {
    const { container } = render(<SheetHost activeSheet="basemap" panelId="p" onSheetChange={() => {}}><p>body</p></SheetHost>);
    expect(container.querySelector('.sheet-host__title-detail')).toBeNull();
  });
});
