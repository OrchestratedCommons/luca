// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import {
  BACKDROP_HEX,
  MIN_LUMA_DELTA,
  S_FLOOR,
  buildCellDisplay,
  cellDisplayColor,
  lumaDelta,
  parseHexColor,
  sourceRgbForValue,
  toHex,
  type GridLayerValues,
} from './compositeGrid';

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

const channelDistance = (aHex: string, bHex: string): number => {
  const [ar, ag, ab] = parseHexColor(aHex);
  const [br, bg, bb] = parseHexColor(bHex);
  return Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb);
};

describe('compositeGrid real-layer-opacity', () => {
  it('single visible layer at strength 0.5 returns alpha 0.5 and source color', () => {
    const display = cellDisplayColor(
      '0',
      [layer('tcl', { '0': 1 }, '#c0299b')],
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-sbtn': false, 'pixel-alerts': false },
      { ...strengthAll, 'pixel-tcl': 0.5 },
    );

    expect(display).toEqual({ color: '#c0299b', alpha: 0.5, layerId: 'tcl' });
  });

  it('three slider positions produce three distinct composites', () => {
    const stack = [layer('tcl', { '0': 1 }, '#c0299b')];
    const at = (alpha: number) => cellDisplayColor(
      '0',
      stack,
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-sbtn': false, 'pixel-alerts': false },
      { ...strengthAll, 'pixel-tcl': alpha },
    );

    const full = at(1);
    const mid = at(0.6);
    const low = at(0.2);

    const key = (d: NonNullable<typeof full>) => `${d.color}@${d.alpha.toFixed(6)}`;
    expect(full).not.toBeNull();
    expect(mid).not.toBeNull();
    expect(low).not.toBeNull();
    expect(new Set([key(full!), key(mid!), key(low!)]).size).toBe(3);
  });

  it('fading TCL reveals SBTN beneath and alpha=0 yields underlying color exactly', () => {
    const stack = [
      layer('sbtn', { '0': 1 }, '#177e4e'),
      layer('tcl', { '0': 1 }, '#c0299b'),
    ];
    const at = (alpha: number) => cellDisplayColor(
      '0',
      stack,
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-alerts': false },
      { ...strengthAll, 'pixel-tcl': alpha, 'pixel-sbtn': 1 },
    );

    const full = at(1)!;
    const half = at(0.5)!;
    const none = at(0)!;

    expect(full.color).toBe('#c0299b');
    expect(none.color).toBe('#177e4e');
    expect(none.alpha).toBeCloseTo(1, 6);
    expect(channelDistance(half.color, '#177e4e')).toBeLessThan(channelDistance(full.color, '#177e4e'));
  });

  it('floor holds at full opacity and is not enforced when user fades', () => {
    const full = cellDisplayColor(
      '0',
      [layer('alerts', { '0': 0.6 }, '#a3134f')],
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-sbtn': false, 'pixel-tcl': false },
      { ...strengthAll, 'pixel-alerts': 1 },
    )!;

    expect(full.alpha).toBe(1);
    expect(lumaDelta(full.color, BACKDROP_HEX)).toBeGreaterThanOrEqual(MIN_LUMA_DELTA);
    expect(sourceRgbForValue('#a3134f', 0.6)).toEqual(sourceRgbForValue('#a3134f', S_FLOOR));

    const faded = cellDisplayColor(
      '0',
      [layer('alerts', { '0': 0.6 }, '#a3134f')],
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-sbtn': false, 'pixel-tcl': false },
      { ...strengthAll, 'pixel-alerts': 0.2 },
    )!;

    expect(faded.alpha).toBe(0.2);
    expect(faded.color).toBe(toHex(...sourceRgbForValue('#a3134f', 0.6)));
  });

  it('all-zero alpha paints nothing and buildCellDisplay omits the cell', () => {
    expect(cellDisplayColor(
      '0',
      [
        layer('jrc', { '0': 1 }, '#6366f1'),
        layer('sbtn', { '0': 1 }, '#177e4e'),
        layer('alerts', { '0': 1 }, '#a3134f'),
        layer('tcl', { '0': 1 }, '#c0299b'),
      ],
      stackOrderZ,
      visibleAll,
      { 'pixel-jrc': 0, 'pixel-sbtn': 0, 'pixel-alerts': 0, 'pixel-tcl': 0 },
    )).toBeNull();

    expect(buildCellDisplay(
      [{ index: 0 }],
      [
        layer('jrc', { '0': 1 }, '#6366f1'),
        layer('sbtn', { '0': 1 }, '#177e4e'),
        layer('alerts', { '0': 1 }, '#a3134f'),
        layer('tcl', { '0': 1 }, '#c0299b'),
      ],
      stackOrderZ,
      visibleAll,
      { 'pixel-jrc': 0, 'pixel-sbtn': 0, 'pixel-alerts': 0, 'pixel-tcl': 0 },
    ).size).toBe(0);
  });

  it('no density ramp - user alpha and source saturation channels stay independent', () => {
    const lowData = cellDisplayColor(
      '0',
      [layer('alerts', { '0': 0.2 }, '#a3134f')],
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-sbtn': false, 'pixel-tcl': false },
      { ...strengthAll, 'pixel-alerts': 0.6 },
    )!;
    const highData = cellDisplayColor(
      '0',
      [layer('alerts', { '0': 1 }, '#a3134f')],
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-sbtn': false, 'pixel-tcl': false },
      { ...strengthAll, 'pixel-alerts': 0.6 },
    )!;

    expect(lowData.alpha).toBe(0.6);
    expect(highData.alpha).toBe(0.6);

    const fadedTcl = cellDisplayColor(
      '0',
      [layer('tcl', { '0': 1 }, '#c0299b')],
      stackOrderZ,
      { ...visibleAll, 'pixel-jrc': false, 'pixel-sbtn': false, 'pixel-alerts': false },
      { ...strengthAll, 'pixel-tcl': 0.3 },
    )!;

    expect(fadedTcl.color).toBe('#c0299b');
  });
});
