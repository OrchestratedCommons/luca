// SPDX-License-Identifier: Apache-2.0

// The legend notes take the full row width, in real Chromium.
//
// Why this cannot be answered in jsdom: `.map-key-label` carries `flex: 0 0 140px` for the LAYER rows (a fixed,
// aligned column), and the legend rows reuse that same class, so a note would wrap inside 140px while its row
// stretched to the sheet's width (the neutral note over five lines). The property under test is a MEASURED box
// edge against the row's own edge, and jsdom applies no CSS and returns zero rects. The confidence block's left
// edge sitting INSIDE the Alerts row's is measured here too.
//
// The mount is the REAL SheetHost + the real Layers section, so the sheet's own `min-width: 300px`
// and the flex/grid chain that gives the row its width are the shipped ones, not a fixture's.

import { describe, it, expect, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import { I18nextProvider } from 'react-i18next';
import '../styles/tokens.css';
import '../styles/MapLayers.css';
import '../styles/MapView.css';
import i18n from '../lib/i18n';
import MapKey from './MapKey';
import SheetHost from './sheetHost';
import type { MapLayer } from '../lib/layerRegistry';

const layers: MapLayer[] = [
  {
    id: 'pixel-tcl',
    labelKey: 'layer.pixelTcl',
    type: 'pixel-window',
    hue: '#c0299b',
    visible: true,
    z: 12,
    source: { kind: 'api', value: '/api/tcl' },
    validated: true,
    fillOpacity: 0.7,
  },
  {
    id: 'pixel-alerts',
    labelKey: 'layer.pixelAlerts',
    type: 'pixel-window',
    hue: '#0000ff',
    visible: true,
    z: 14,
    source: { kind: 'api', value: '/api/alerts' },
    validated: true,
    fillOpacity: 0.8,
  },
  {
    id: 'parcels',
    labelKey: 'layer.parcels',
    type: 'vector',
    hue: '#c6ec6a',
    visible: true,
    z: 20,
    source: { kind: 'api', value: '/api/parcels' },
    validated: true,
  },
];

const visible = { 'pixel-tcl': true, 'pixel-alerts': true, parcels: true };
const opacity = { 'pixel-tcl': 0.7, 'pixel-alerts': 0.8 };

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...opts });

const mounted: Array<{ host: HTMLElement; root: Root }> = [];

function mount(width: number): HTMLElement {
  const host = document.createElement('div');
  host.style.cssText = `position:relative;width:${width}px;height:900px;overflow:hidden;background:#fff;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(
    <I18nextProvider i18n={i18n}>
      <SheetHost activeSheet="layers" panelId="legend-width-panel" onSheetChange={() => {}}>
        <MapKey
          section="layers"
          layers={layers}
          visible={visible}
          opacity={opacity}
          onToggle={() => {}}
          onOpacityChange={() => {}}
          showDensity
          onShowDensityChange={() => {}}
          vizgridKey={{
            factor: 8,
            densityNote: 'Zoomed out, squares show where TCL is present.',
            wholeViewMapped: true,
          }}
        />
      </SheetHost>
    </I18nextProvider>,
  );
  mounted.push({ host, root });
  return host;
}

afterEach(() => {
  while (mounted.length > 0) {
    const { host, root } = mounted.pop()!;
    root.unmount();
    host.remove();
  }
});

describe('legend notes take the full row width', () => {
  it('every legend note box reaches its row edge, and the neutral note wraps to at most two lines', async () => {
    await page.viewport(1280, 900);
    const host = mount(1280);
    await new Promise((r) => setTimeout(r, 80));

    const rows = [...host.querySelectorAll('.map-key-legend-row')] as HTMLElement[];
    expect(rows.length).toBeGreaterThanOrEqual(7); // gray, dashed, neutral, square size, whole view, hover, density

    for (const row of rows) {
      const label = row.querySelector('.map-key-label') as HTMLElement;
      expect(label, 'every legend row carries a note').not.toBeNull();
      const rowRect = row.getBoundingClientRect();
      const labelRect = label.getBoundingClientRect();
      expect(
        Math.abs(rowRect.right - labelRect.right),
        `note right edge vs row right edge for "${label.textContent}"`,
      ).toBeLessThanOrEqual(4);
    }

    // The neutral note is the long one: at a 140px basis it wrapped to five
    // lines. Count the rendered line boxes through a Range (the label is one block box).
    const neutral = rows.find((row) => row.textContent?.includes(t('vizgrid.key.insideNeutral')))!;
    expect(neutral).toBeTruthy();
    const label = neutral.querySelector('.map-key-label') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(label);
    const lineCount = range.getClientRects().length;
    expect(lineCount, 'the neutral note wraps to at most two lines').toBeLessThanOrEqual(2);
  });

  it('the LAYER rows keep their aligned label column (the note width is not bought by shrinking it)', async () => {
    await page.viewport(1280, 900);
    const host = mount(1280);
    await new Promise((r) => setTimeout(r, 80));

    // The REGISTRY layer rows are the `.map-key-row`s that carry a swatch; the "Show density" row is a
    // `.map-key-row` too but has no swatch, so it is not part of the aligned label column.
    const layerLabels = ([...host.querySelectorAll('.map-key-row')] as HTMLElement[])
      .filter((row) => row.querySelector('.map-key-swatch') != null)
      .map((row) => row.querySelector('.map-key-label') as HTMLElement);
    expect(layerLabels.length).toBeGreaterThanOrEqual(3);
    const lefts = layerLabels.map((label) => Math.round(label.getBoundingClientRect().left));
    const widths = layerLabels.map((label) => label.getBoundingClientRect().width);
    expect(new Set(lefts).size, 'layer labels share one left edge').toBe(1);
    expect(Math.max(...widths) - Math.min(...widths), 'layer labels share one width').toBeLessThanOrEqual(1);

    const legendLabel = host.querySelector('.map-key-legend-row .map-key-label') as HTMLElement;
    expect(legendLabel.getBoundingClientRect().width).toBeGreaterThan(widths[0]);
  });

  it('the confidence block is indented inside the Alerts row', async () => {
    await page.viewport(1280, 900);
    const host = mount(1280);
    await new Promise((r) => setTimeout(r, 80));

    const block = host.querySelector('.map-key-alerts-rows') as HTMLElement;
    expect(block).not.toBeNull();
    const alertsRow = block.previousElementSibling as HTMLElement;
    expect(alertsRow.classList.contains('map-key-row')).toBe(true);
    expect(block.getBoundingClientRect().left).toBeGreaterThan(alertsRow.getBoundingClientRect().left);
  });
});
