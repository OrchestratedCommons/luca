// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { LAYER_HUE, buildLayerRegistry, isLossLayer, GRID_LAYER_IDS } from './layerRegistry';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('buildLayerRegistry ef option', () => {
  it('has no eftcl row without the option (every other tab)', () => {
    expect(buildLayerRegistry('production').map((l) => l.id)).not.toContain('pixel-eftcl');
    expect(buildLayerRegistry('production', {}).map((l) => l.id)).not.toContain('pixel-eftcl');
  });

  it('adds one eftcl row with the declared hue, above tcl and below parcels', () => {
    const reg = buildLayerRegistry('production', { ef: true });
    const row = reg.find((l) => l.id === 'pixel-eftcl')!;
    expect(row).toBeTruthy();
    expect(row.hue).toBe(LAYER_HUE.eftcl);
    expect(LAYER_HUE.eftcl).toBe('#e8590c');
    expect(row.z).toBeGreaterThan(reg.find((l) => l.id === 'pixel-tcl')!.z);
    expect(row.z).toBeLessThan(reg.find((l) => l.id === 'parcels')!.z);
    expect(reg.filter((l) => l.id === 'pixel-eftcl')).toHaveLength(1);
  });

  it('eftcl is the top of the paint order and is a loss layer', () => {
    expect(GRID_LAYER_IDS.at(-1)).toBe('eftcl');
    expect(isLossLayer('eftcl')).toBe(true);
    expect(isLossLayer('tcl')).toBe(true);
    expect(isLossLayer('alerts')).toBe(false);
  });

  it('the tokens.css --luc-data-eftcl equals LAYER_HUE.eftcl', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf-8');
    expect(css.match(/--luc-data-eftcl:\s*(#[0-9a-fA-F]{6})/)?.[1].toLowerCase()).toBe(LAYER_HUE.eftcl);
  });
});
