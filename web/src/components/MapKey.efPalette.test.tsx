// SPDX-License-Identifier: Apache-2.0
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import MapKey from './MapKey';
import { efRangeColors } from '../lib/efPalette';
import { buildLayerRegistry } from '../lib/layerRegistry';

const registry = buildLayerRegistry('ok', { ef: true });
const eftcl = registry.find((l) => l.id === 'pixel-eftcl')!;
const props = {
  layers: [eftcl],
  visible: { 'pixel-eftcl': true },
  opacity: {},
  onToggle: () => {},
  onOpacityChange: () => {},
};
const years = [2006, 2007, 2008, 2009, 2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025];

describe('MapKey eftcl year legend', () => {
  it('shows the range-trimmed bar: colours == efRangeColors, ticks every 5 + both ends; chip keeps its hue', () => {
    const { container } = render(<MapKey {...props} efLegend={{ years }} />);
    const sw = Array.from(container.querySelectorAll('[data-ef-year]')) as HTMLElement[];
    expect(sw.map((e) => Number(e.dataset.efYear))).toEqual(years);
    expect(sw.map((e) => e.dataset.efColor)).toEqual(efRangeColors(years));
    const ticks = Array.from(container.querySelectorAll('[data-ef-tick]')).map((e) => Number(e.getAttribute('data-ef-tick')));
    expect(ticks).toEqual([2006, 2010, 2015, 2020, 2025]);
    const chip = container.querySelector('[data-ef-legend]')!.previousElementSibling!.querySelector('.map-key-swatch') as HTMLElement;
    expect(chip.style.backgroundColor).toBe('rgb(232, 89, 12)');
  });
  it('without efLegend the row is unchanged (no bar)', () => {
    const { container } = render(<MapKey {...props} />);
    expect(container.querySelector('[data-ef-legend]')).toBeNull();
  });
});
