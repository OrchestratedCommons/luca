// SPDX-License-Identifier: Apache-2.0

// The legend rows are samples, not controls.
//
// The legend marks used to sit in the SAME column as the layer checkboxes at the checkbox's own size and outline
// (mark 14x14, `1px solid` + `2px` radius; checkbox 13x13), so the legend read as a second set of toggles. Two
// properties remove the ambiguity and both are pinned here: the rows live in their own Legend subsection that
// holds NO control, and the mark's own CSS box is not a checkbox's box. jsdom applies no CSS, so the second
// property is read from the ONE stylesheet declaration, the same way `mapPanels.test.tsx` pins its marks,
// rather than restated as literals that could drift from what ships.

import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import MapKey from './MapKey';
import type { MapLayer } from '../lib/layerRegistry';

const layers: MapLayer[] = [
  {
    id: 'pixel-tcl',
    labelKey: 'layer.pixelTcl',
    type: 'pixel-window',
    hue: '#ff1db4',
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

/**
 * The Layers surface: the chip sheet's section, with the grid ON (the legend
 * rows exist only with `vizgridKey`). Every row that can render is present, so an absence assertion below
 * is about the whole legend and not about one tier's subset.
 */
function renderLayersSheet(extra: Record<string, unknown> = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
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
          densityNote: t('vizgrid.densityNote', { layers: 'TCL' }),
          wholeViewMapped: true,
        }}
        {...(extra as any)}
      />
    </I18nextProvider>,
  );
}

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('the legend is a subsection of samples, not a column of controls', () => {
  it('every legend row renders under the Legend heading, and the subsection holds no checkbox', () => {
    const { container } = renderLayersSheet();

    const legend = container.querySelector('.map-key-legend') as HTMLElement;
    expect(legend, 'the legend rows must live in their own subsection').toBeTruthy();

    // The heading answers "what is that box?": a named subsection, not a bare row.
    const title = legend.querySelector('.map-key-legend-title') as HTMLElement;
    expect(title, 'the subsection must carry a heading').toBeTruthy();
    expect(title.textContent).toBe(t('vizgrid.key.legendTitle'));

    // The legend's own meaning-carrying rows are all inside it (they must not sit loose in the
    // key's row column, indistinguishable from the layer rows above).
    const rows = [...legend.querySelectorAll('.map-key-legend-row')] as HTMLElement[];
    expect(rows.length).toBeGreaterThanOrEqual(5);
    for (const key of ['vizgrid.key.gray', 'vizgrid.key.insideNeutral', 'vizgrid.key.edgeLine', 'vizgrid.key.squareSize']) {
      expect(legend.contains(screen.getByText(t(key))), `${key} must render inside the Legend subsection`).toBe(true);
    }
    // Every row that CARRIES a mark is in the subsection too (no mark escapes into the control column).
    for (const mark of [...legend.querySelectorAll('.map-key-legend-mark')]) {
      expect(mark.closest('.map-key-legend')).toBe(legend);
    }

    // NOTHING in the legend is a control: no checkbox input, no element carrying the checkbox's class.
    for (const row of rows) {
      expect(row.querySelector('input[type="checkbox"]'), `a legend row carries a checkbox: "${row.textContent}"`).toBeNull();
      expect(row.querySelector('.map-key-toggle'), `a legend row carries the checkbox class: "${row.textContent}"`).toBeNull();
      expect(row.querySelector('input, button, [role="checkbox"]')).toBeNull();
    }
    expect(legend.querySelectorAll('input[type="checkbox"]').length).toBe(0);
    expect(legend.querySelectorAll('.map-key-toggle').length).toBe(0);

    // ...and the ONE real control in this block stays a real control, OUTSIDE the legend subsection.
    const densityToggle = screen.getByRole('checkbox', { name: t('vizgrid.key.showDensity') });
    expect(legend.contains(densityToggle), 'the "Show density" toggle is a control and must stay outside the legend').toBe(false);
    expect((densityToggle as HTMLInputElement).className).toContain('map-key-toggle');
  });

  it('the floating key renders the same subsection (one carrier, two surfaces)', () => {
    const { container } = renderLayersSheet({ section: undefined });
    const legend = container.querySelector('.map-key-legend') as HTMLElement;
    expect(legend).toBeTruthy();
    expect(legend.querySelector('.map-key-legend-title')!.textContent).toBe(t('vizgrid.key.legendTitle'));
    expect(legend.querySelectorAll('input').length).toBe(0);
  });

  it('the mark is a borderless 16px map cell — the checkbox-shaped box cannot come back', () => {
    const css = readFileSync(resolve(__dirname, '../styles/MapLayers.css'), 'utf-8');
    const mark = css.match(/\.map-key-legend-mark\s*\{([\s\S]*?)\}/)![1];
    const none = css.match(/\.map-key-legend-mark--none\s*\{([\s\S]*?)\}/)![1];

    // A map-cell sample: square corners, no outline, larger than the 13px native checkbox beside it.
    expect(mark).toMatch(/border:\s*0/);
    expect(mark).toMatch(/border-radius:\s*0/);
    expect(mark).toMatch(/width:\s*16px/);
    expect(mark).toMatch(/height:\s*16px/);
    // An outlined, rounded 12px square is exactly what a reader takes for a control, so neither declaration may
    // return to the mark's own rule.
    expect(mark).not.toMatch(/border:\s*1px solid/);
    expect(mark).not.toMatch(/border-radius:\s*[1-9]/);

    // The neutral sample is a TEXTURE (an unpainted cell), not a white box with a gray outline.
    expect(none).toMatch(/background-image:[\s]*repeating-linear-gradient/);
    expect(none).not.toMatch(/border-color/);
    expect(none).not.toMatch(/background:\s*transparent/);
  });
});
