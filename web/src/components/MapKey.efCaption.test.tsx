// SPDX-License-Identifier: Apache-2.0
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import MapKey from './MapKey';
import { buildLayerRegistry } from '../lib/layerRegistry';
import { mapLayersCss, selectorBlocks } from '../styles/MapLayers.css.testSupport';

const eftcl = buildLayerRegistry('ok', { ef: true }).find((l) => l.id === 'pixel-eftcl')!;
const years = [2006, 2007, 2008, 2009, 2010];

describe('EF legend caption is at key size', () => {
  it('uses the shared 11px key class and declares no size of its own', () => {
    const { container } = render(
      <MapKey layers={[eftcl]} visible={{ 'pixel-eftcl': true }} opacity={{}} onToggle={() => {}} onOpacityChange={() => {}} efLegend={{ years }} />,
    );
    const caption = container.querySelector('.map-key-ef-caption')!;
    expect(caption.classList.contains('map-key-confidence-row')).toBe(true);
    expect(selectorBlocks(mapLayersCss, '.map-key-confidence-row').join('\n')).toMatch(/font-size:\s*11px/);
    // Negative control: no block for the caption class sets a size.
    for (const block of selectorBlocks(mapLayersCss, '.map-key-ef-caption')) expect(block).not.toMatch(/font-size/);
  });
});
