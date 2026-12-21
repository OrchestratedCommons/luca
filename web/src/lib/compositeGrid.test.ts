// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BACKDROP_HEX,
  FLOOR_DERIVATION_INPUTS,
  MAP_KEY_SWATCH_BACKDROP_HEX,
  MIN_LUMA_DELTA,
  S_FLOOR,
  buildCellDisplay,
  cellDisplayColor,
  compositeOverBackdrop,
  confidenceSwatchColor,
  lumaDelta,
  sourceColorForValue,
  type GridLayerValues,
} from './compositeGrid';
import { buildLayerRegistry } from './layerRegistry';

const layer = (
  id: 'jrc' | 'sbtn' | 'tcl' | 'alerts',
  values: Record<string, number>,
  hue: string,
): GridLayerValues => ({
  id,
  label: id.toUpperCase(),
  hue,
  validated: true,
  empty: false,
  values,
  dated: null,
});

const stackOrderZ = { jrc: 12, sbtn: 13, alerts: 14, tcl: 15 };
const visibleAll = { 'pixel-jrc': true, 'pixel-sbtn': true, 'pixel-alerts': true, 'pixel-tcl': true };
const strengthAll = { 'pixel-jrc': 1, 'pixel-sbtn': 1, 'pixel-alerts': 1, 'pixel-tcl': 1 };

// Compact fixture derived from a real captured payload.
const loc243Cells = [
  { index: 124 },
  { index: 125 },
  { index: 126 },
  { index: 127 },
  { index: 130 },
  { index: 131 },
  { index: 2769 },
  { index: 16476 },
];

const loc243Layers = [
  layer('jrc', { '125': 1, '126': 1, '127': 1, '2769': 1, '16476': 1 }, '#6366f1'),
  layer('sbtn', { '125': 1, '126': 1, '127': 1, '2769': 1, '16476': 1 }, '#177e4e'),
  layer('tcl', { '2769': 1 }, '#c0299b'),
  layer('alerts', { '16476': 0.6 }, '#a3134f'),
];

describe('compositeGrid bottom-up alpha-OVER model', () => {
  it('NEG-CTRL: TCL-only s=1 strength=1 returns exact key color #c0299b', () => {
    const display = buildCellDisplay(
      [{ index: 0 }],
      [layer('tcl', { '0': 1 }, '#c0299b')],
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-sbtn': false, 'pixel-alerts': false },
      strengthAll,
    );
    expect(display.get(0)?.color).toBe('#c0299b');
    expect(display.get(0)?.layerId).toBe('tcl');
  });

  it('NEG-CTRL: all four present with s=1 paints top-most TCL exactly (no bleed)', () => {
    const display = buildCellDisplay(
      [{ index: 0 }],
      [
        layer('jrc', { '0': 1 }, '#6366f1'),
        layer('sbtn', { '0': 1 }, '#177e4e'),
        layer('alerts', { '0': 1 }, '#a3134f'),
        layer('tcl', { '0': 1 }, '#c0299b'),
      ],
      stackOrderZ,
      visibleAll,
      strengthAll,
    );
    expect(display.get(0)).toEqual({ color: '#c0299b', alpha: 1, layerId: 'tcl' });
  });

  it('hue uniformity for JRC at s∈{0.03,0.5,1.0} and exact key at s=1', () => {
    const cells = [{ index: 0 }, { index: 1 }, { index: 2 }];
    const display = buildCellDisplay(
      cells,
      [layer('jrc', { '0': 0.03, '1': 0.5, '2': 1.0 }, '#6366f1')],
      stackOrderZ,
      { ...visibleAll, 'pixel-sbtn': false, 'pixel-alerts': false, 'pixel-tcl': false },
      strengthAll,
    );

    expect(display.get(0)?.color).toBe('#e0e0fc');
    expect(display.get(1)?.color).toBe('#a1a3f7');
    expect(display.get(2)?.color).toBe('#6366f1');
  });

  it('z-order fixed under toggles; winner sequence tcl→alerts→tcl', () => {
    const layers = [
      layer('sbtn', { '0': 1 }, '#177e4e'),
      layer('alerts', { '0': 1 }, '#a3134f'),
      layer('tcl', { '0': 1 }, '#c0299b'),
    ];

    const on = buildCellDisplay([{ index: 0 }], layers, stackOrderZ, visibleAll, strengthAll);
    const noSbtn = buildCellDisplay(
      [{ index: 0 }],
      layers,
      stackOrderZ,
      { ...visibleAll, 'pixel-sbtn': false },
      strengthAll,
    );
    const noTcl = buildCellDisplay(
      [{ index: 0 }],
      layers,
      stackOrderZ,
      { ...visibleAll, 'pixel-tcl': false },
      strengthAll,
    );

    expect(on.get(0)).toEqual({ color: '#c0299b', alpha: 1, layerId: 'tcl' });
    expect(noSbtn.get(0)).toEqual({ color: '#c0299b', alpha: 1, layerId: 'tcl' });
    expect(noTcl.get(0)).toEqual({ color: '#a3134f', alpha: 1, layerId: 'alerts' });

    const restoreTcl = buildCellDisplay([{ index: 0 }], layers, stackOrderZ, visibleAll, strengthAll);
    expect(restoreTcl.get(0)?.layerId).toBe('tcl');
  });

  it('alerts confidence levels: conf-3 is floored and conf-4 stays source hue', () => {
    const display = buildCellDisplay(
      [{ index: 0 }, { index: 1 }],
      [layer('alerts', { '0': 0.6, '1': 1 }, '#a3134f')],
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-sbtn': false, 'pixel-tcl': false },
      strengthAll,
    );

    expect(display.get(0)?.color).toBe('#b54272');
    expect(display.get(1)?.color).toBe('#a3134f');
  });

  it('alpha contract: 6-digit hex, absent cell returns null', () => {
    const present = cellDisplayColor(
      '0',
      [layer('tcl', { '0': 1 }, '#c0299b')],
      stackOrderZ,
      visibleAll,
      strengthAll,
    );
    const absent = cellDisplayColor('9', [layer('tcl', { '0': 1 }, '#c0299b')], stackOrderZ, visibleAll, strengthAll);

    expect(present).toEqual({ color: '#c0299b', alpha: 1, layerId: 'tcl' });
    expect(present?.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(absent).toBeNull();
  });

  it('strength slider: o=0.5 and o=1 keep source color while alpha tracks slider', () => {
    const half = buildCellDisplay(
      [{ index: 0 }],
      [layer('tcl', { '0': 1 }, '#c0299b')],
      stackOrderZ,
      visibleAll,
      { ...strengthAll, 'pixel-tcl': 0.5 },
    );
    const full = buildCellDisplay(
      [{ index: 0 }],
      [layer('tcl', { '0': 1 }, '#c0299b')],
      stackOrderZ,
      visibleAll,
      strengthAll,
    );

    expect(half.get(0)).toEqual({ color: '#c0299b', alpha: 0.5, layerId: 'tcl' });
    expect(full.get(0)).toEqual({ color: '#c0299b', alpha: 1, layerId: 'tcl' });
  });

  it('SBTN@0.5 over JRC yields #3d72a0 (RED-before / GREEN-after gate)', () => {
    const display = cellDisplayColor(
      '0',
      [layer('jrc', { '0': 1 }, '#6366f1'), layer('sbtn', { '0': 1 }, '#177e4e')],
      stackOrderZ,
      { ...visibleAll, 'pixel-alerts': false, 'pixel-tcl': false },
      { ...strengthAll, 'pixel-sbtn': 0.5 },
    );

    expect(display).toEqual({ color: '#3d72a0', alpha: 1, layerId: 'sbtn' });
  });

  it('T-BACKDROP: SBTN@0.5 alone and over-JRC stack keep exact transparent-origin outputs', () => {
    const overJrc = cellDisplayColor(
      '0',
      [layer('jrc', { '0': 1 }, '#6366f1'), layer('sbtn', { '0': 1 }, '#177e4e')],
      stackOrderZ,
      { ...visibleAll, 'pixel-alerts': false, 'pixel-tcl': false },
      { ...strengthAll, 'pixel-sbtn': 0.5 },
    );

    const overGray = cellDisplayColor(
      '0',
      [layer('sbtn', { '0': 1 }, '#177e4e')],
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-alerts': false, 'pixel-tcl': false },
      { ...strengthAll, 'pixel-sbtn': 0.5 },
    );

    expect(overGray).toEqual({ color: '#177e4e', alpha: 0.5, layerId: 'sbtn' });
    expect(overJrc).toEqual({ color: '#3d72a0', alpha: 1, layerId: 'sbtn' });
    expect(overGray).not.toEqual(overJrc);
  });

  it('JRC + SBTN@0.5 + TCL@0.5 yields #7f4e9d (RED-before / GREEN-after gate)', () => {
    const display = cellDisplayColor(
      '0',
      [
        layer('jrc', { '0': 1 }, '#6366f1'),
        layer('sbtn', { '0': 1 }, '#177e4e'),
        layer('tcl', { '0': 1 }, '#c0299b'),
      ],
      stackOrderZ,
      { ...visibleAll, 'pixel-alerts': false },
      { ...strengthAll, 'pixel-sbtn': 0.5, 'pixel-tcl': 0.5 },
    );

    expect(display).toEqual({ color: '#7f4e9d', alpha: 1, layerId: 'tcl' });
  });

  it('negative control: α=0 top layer contributes identity; green before and after the strength branch deletion', () => {
    const display = cellDisplayColor(
      '0',
      [
        layer('sbtn', { '0': 1 }, '#177e4e'),
        layer('tcl', { '0': 1 }, '#c0299b'),
      ],
      stackOrderZ,
      visibleAll,
      { ...strengthAll, 'pixel-tcl': 0 },
    );

    expect(display?.layerId).toBe('sbtn');
    expect(display?.color).toBe('#177e4e');
    expect(display?.color).not.toBe('#ffffff');
  });

  it('order-sensitive bottom-up OVER returns #6d558f (not top-down #636dda)', () => {
    const display = cellDisplayColor(
      '0',
      [
        layer('jrc', { '0': 1 }, '#6366f1'),
        layer('sbtn', { '0': 1 }, '#177e4e'),
        layer('tcl', { '0': 1 }, '#c0299b'),
      ],
      stackOrderZ,
      { ...visibleAll, 'pixel-alerts': false },
      { ...strengthAll, 'pixel-jrc': 0.8, 'pixel-sbtn': 0.6, 'pixel-tcl': 0.4 },
    );

    expect(display?.layerId).toBe('tcl');
    expect(display?.color).toBe('#6d558f');
    expect(display?.color).not.toBe('#636dda');
  });

  it('top entry with s=0 contributes nothing; lower SBTN remains visible', () => {
    const display = cellDisplayColor(
      '0',
      [
        layer('sbtn', { '0': 1 }, '#177e4e'),
        layer('tcl', { '0': 0 }, '#c0299b'),
      ],
      stackOrderZ,
      visibleAll,
      strengthAll,
    );

    expect(display).toEqual({ color: '#177e4e', alpha: 1, layerId: 'sbtn' });
  });

  it('JRC(s=0.5) under SBTN@0.5 yields #5c91a2', () => {
    const display = cellDisplayColor(
      '0',
      [
        layer('jrc', { '0': 0.5 }, '#6366f1'),
        layer('sbtn', { '0': 1 }, '#177e4e'),
      ],
      stackOrderZ,
      { ...visibleAll, 'pixel-alerts': false, 'pixel-tcl': false },
      { ...strengthAll, 'pixel-sbtn': 0.5 },
    );

    expect(display).toEqual({ color: '#5c91a2', alpha: 1, layerId: 'sbtn' });
  });

  it('real location 243 data: overlap cell blends distinctly and shifts with opacity change', () => {
    const halfOpacity = cellDisplayColor(
      '125',
      loc243Layers,
      stackOrderZ,
      visibleAll,
      { ...strengthAll, 'pixel-sbtn': 0.5 },
    );
    const fullOpacity = cellDisplayColor('125', loc243Layers, stackOrderZ, visibleAll, strengthAll);

    expect(halfOpacity).toEqual({ color: '#3d72a0', alpha: 1, layerId: 'sbtn' });
    expect(halfOpacity?.color).not.toBe('#6366f1');
    expect(halfOpacity?.color).not.toBe('#177e4e');

    expect(fullOpacity).toEqual({ color: '#177e4e', alpha: 1, layerId: 'sbtn' });
    expect(halfOpacity?.color).not.toBe(fullOpacity?.color);

    const secondOverlap = cellDisplayColor(
      '126',
      loc243Layers,
      stackOrderZ,
      visibleAll,
      { ...strengthAll, 'pixel-sbtn': 0.5 },
    );
    expect(secondOverlap).toEqual(halfOpacity);
  });

  it('real location 243 data: in-grid empty cells stay null and are omitted from buildCellDisplay', () => {
    const emptyColor = cellDisplayColor('124', loc243Layers, stackOrderZ, visibleAll, strengthAll);
    expect(emptyColor).toBeNull();

    const display = buildCellDisplay(loc243Cells, loc243Layers, stackOrderZ, visibleAll, strengthAll);
    expect(display.has(124)).toBe(false);
    expect(display.has(130)).toBe(false);
    expect(display.has(131)).toBe(false);

    expect(display.get(125)).toEqual({ color: '#177e4e', alpha: 1, layerId: 'sbtn' });
  });

  it('real location 243 data: overlap blends render while empty cells remain transparent', () => {
    const display = buildCellDisplay(
      loc243Cells,
      loc243Layers,
      stackOrderZ,
      visibleAll,
      { ...strengthAll, 'pixel-sbtn': 0.5, 'pixel-tcl': 0.5 },
    );

    expect(display.get(125)).toEqual({ color: '#3d72a0', alpha: 1, layerId: 'sbtn' });
    expect(display.get(126)).toEqual({ color: '#3d72a0', alpha: 1, layerId: 'sbtn' });
    expect(display.get(2769)).toEqual({ color: '#7f4e9d', alpha: 1, layerId: 'tcl' });

    expect(display.has(124)).toBe(false);
    expect(display.has(130)).toBe(false);
    expect(display.has(131)).toBe(false);
  });

  it('negative control: strength=0 topmost visible layer falls through to lower layer, not opaque white', () => {
    const display = cellDisplayColor(
      '0',
      [
        layer('sbtn', { '0': 1 }, '#177e4e'),
        layer('tcl', { '0': 1 }, '#c0299b'),
      ],
      stackOrderZ,
      visibleAll,
      { ...strengthAll, 'pixel-tcl': 0 },
    );

    expect(display?.layerId).toBe('sbtn');
    expect(display?.color).toBe('#177e4e');
    expect(display?.color).not.toBe('#ffffff');
  });

  it('conf-3 alerts source colour is clamped by S_FLOOR', () => {
    expect(S_FLOOR).toBe(0.8);
    expect(sourceColorForValue('#a3134f', 0.6)).toBe('#b54272');
    expect(sourceColorForValue('#a3134f', S_FLOOR)).toBe('#b54272');
    expect(sourceColorForValue('#a3134f', 1.0)).toBe('#a3134f');
    expect(lumaDelta(sourceColorForValue('#a3134f', 0.6), '#ffffff')).toBeGreaterThanOrEqual(MIN_LUMA_DELTA);
  });

  it('negative control: disabling the floor changes conf-3 source colour', () => {
    const floored = sourceColorForValue('#a3134f', 0.6, true);
    const disabled = sourceColorForValue('#a3134f', 0.6, false);
    expect(disabled).toBe('#c87195');
    expect(floored).toBe('#b54272');
    expect(disabled).not.toBe(floored);
  });

  it('negative control: zero/negative alerts saturation must not be floored into a visible signal', () => {
    expect(sourceColorForValue('#a3134f', 0, true)).toBe('#ffffff');
    expect(sourceColorForValue('#a3134f', -0.2, true)).toBe('#ffffff');
    expect(sourceColorForValue('#a3134f', 0.6, true)).toBe('#b54272');
  });

  it('derivation hue matches registry alerts hue', () => {
    const alertsLayer = buildLayerRegistry('alerts_validated').find((layer) => layer.id === 'pixel-alerts');
    expect(alertsLayer?.hue.toLowerCase()).toBe(FLOOR_DERIVATION_INPUTS.alertsHue);
  });

  it('legend backdrop constant remains the fixed gray basis', () => {
    expect(BACKDROP_HEX).toBe('#dddddd');
  });

  it('default full-strength composites carry alpha 1 (opaque parity)', () => {
    const display = cellDisplayColor(
      '0',
      [
        layer('jrc', { '0': 1 }, '#6366f1'),
        layer('sbtn', { '0': 1 }, '#177e4e'),
        layer('alerts', { '0': 1 }, '#a3134f'),
        layer('tcl', { '0': 1 }, '#c0299b'),
      ],
      stackOrderZ,
      visibleAll,
      strengthAll,
    );

    expect(display?.alpha).toBe(1);
  });

  it('confidenceSwatchColor: highest confidence keeps the source hue', () => {
    expect(confidenceSwatchColor('#a3134f', 1.0)).toBe('#a3134f');
  });

  it('confidenceSwatchColor: high confidence applies floor before compositing', () => {
    expect(confidenceSwatchColor('#a3134f', 0.6)).toBe('#b54272');
    expect(confidenceSwatchColor('#a3134f', 0.6)).not.toBe('#a3134f');
  });

  it('confidenceSwatchColor: tracks alpha over declared swatch backdrop', () => {
    expect(MAP_KEY_SWATCH_BACKDROP_HEX).toBe('#ffffff');
    expect(compositeOverBackdrop('#a3134f', 0.8, MAP_KEY_SWATCH_BACKDROP_HEX)).toBe('#b54272');
    expect(confidenceSwatchColor('#a3134f', 1.0, 0.8)).toBe('#b54272');
    expect(confidenceSwatchColor('#a3134f', 0.6, 0.8)).toBe('#c4688e');
  });

  it('swatch backdrop constant matches --luc-surface token', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    const match = css.match(/--luc-surface:[\s]*(#[0-9a-fA-F]{6})/);
    expect(match?.[1].toLowerCase()).toBe(MAP_KEY_SWATCH_BACKDROP_HEX);
  });

  it('confidenceSwatchColor: undefined hue is fail-safe and returns empty string', () => {
    expect(() => confidenceSwatchColor(undefined as unknown as string, 0.6)).not.toThrow();
    expect(confidenceSwatchColor(undefined as unknown as string, 0.6)).toBe('');
  });

  it('confidenceSwatchColor: malformed hue is returned unchanged without NaN', () => {
    expect(() => confidenceSwatchColor('not-a-hex', 0.6)).not.toThrow();
    expect(confidenceSwatchColor('not-a-hex', 0.6)).toBe('not-a-hex');
    expect(confidenceSwatchColor('#a3134f', 0.6)).not.toContain('NaN');
  });
});
