// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MapKey from './MapKey';
import i18n from '../lib/i18n';
import type { MapLayer } from '../lib/layerRegistry';
import { DEFAULT_THEME_PACK } from '../lib/palette';
import { DEFAULT_STROKE_STYLE } from '../lib/mapStrokeStyles';
import { saveNew } from './MapKey.template.testSupport';

// Boundary line and selection halo live in the STYLE sheet: a free colour, width, and (halo only) opacity.
// The eight quick picks are a THEME PACK saved with the configuration.

const layers: MapLayer[] = [
  {
    id: 'parcels',
    labelKey: 'layer.parcels',
    type: 'vector',
    hue: '#c6ec6a',
    visible: true,
    z: 20,
    source: { kind: 'api', value: '/api/y' },
    validated: true,
  },
  {
    id: 'selection',
    labelKey: 'layer.selection',
    type: 'vector',
    hue: '#ffd400',
    visible: true,
    z: 40,
    source: { kind: 'inline', value: 'selected-row-state' },
    validated: true,
  },
];

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, { ns: 'map', ...opts });
const boundaryGroup = () => screen.getByRole('group', { name: t('key.style.boundaryTitle') });
const haloGroup = () => screen.getByRole('group', { name: t('key.style.haloTitle') });
const optionValues = (el: HTMLElement) => Array.from((el as HTMLSelectElement).options).map((o) => o.value);

function renderSection(section: 'style' | 'layers' | 'config', overrides: Record<string, unknown> = {}) {
  const handlers = {
    onColorChange: vi.fn(),
    onStrokeChange: vi.fn(),
    onThemePackChange: vi.fn(),
    onTemplateLoad: vi.fn(),
  };
  const utils = render(
    <MapKey
      layers={layers}
      visible={{ parcels: true, selection: true }}
      opacity={{}}
      onToggle={() => {}}
      onOpacityChange={() => {}}
      color={{ parcels: '#c6ec6a', selection: '#ffd400' }}
      stroke={DEFAULT_STROKE_STYLE}
      themePack={[...DEFAULT_THEME_PACK]}
      section={section}
      {...handlers}
      {...overrides}
    />,
  );
  return { ...utils, ...handlers };
}

describe('the Style sheet: boundary line and selection halo', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('shows the boundary line (colour, width 1/2/3, no opacity control) and the selection halo (colour, width 3/6/10, opacity 25/40/60%)', () => {
    renderSection('style');
    const boundary = boundaryGroup();
    expect((within(boundary).getByLabelText(t('key.style.colourAria', { label: t('key.style.boundaryTitle') })) as HTMLInputElement).type).toBe('color');
    expect(optionValues(within(boundary).getByRole('combobox', { name: t('key.style.width') }))).toEqual(['1', '2', '3']);
    expect(within(boundary).queryByRole('combobox', { name: t('key.style.opacity') }), 'a boundary is fully opaque by construction').toBeNull();
    const halo = haloGroup();
    expect((within(halo).getByLabelText(t('key.style.colourAria', { label: t('key.style.haloTitle') })) as HTMLInputElement).type).toBe('color');
    expect(optionValues(within(halo).getByRole('combobox', { name: t('key.style.width') }))).toEqual(['3', '6', '10']);
    expect(optionValues(within(halo).getByRole('combobox', { name: t('key.style.opacity') }))).toEqual(['0.25', '0.4', '0.6']);
  });

  // The free colour input showed the current colour beside quick pick 1 of the same colour, two
  // identical squares with nothing saying which one opens the picker. Each input sits in a label with a visible caption.
  it('each free colour input carries a visible caption, and the caption key resolves', () => {
    renderSection('style');
    expect(t('key.style.customColour'), 'the caption key must resolve in en').not.toBe('key.style.customColour');
    for (const group of [boundaryGroup(), haloGroup()]) {
      const input = group.querySelector<HTMLInputElement>('input[type="color"]');
      expect(input, 'positive control: the group has a colour input').not.toBeNull();
      const label = input!.closest('label.map-style-custom');
      expect(label, 'the colour input sits in a captioned label').not.toBeNull();
      expect(label!.textContent).toBe(t('key.style.customColour'));
    }
  });

  it('any colour from the picker reaches onColorChange for the right layer', () => {
    const { onColorChange } = renderSection('style');
    fireEvent.change(within(boundaryGroup()).getByLabelText(t('key.style.colourAria', { label: t('key.style.boundaryTitle') })), {
      target: { value: '#1f7a5a' },
    });
    expect(onColorChange).toHaveBeenCalledWith('parcels', '#1f7a5a');
    fireEvent.change(within(haloGroup()).getByLabelText(t('key.style.colourAria', { label: t('key.style.haloTitle') })), {
      target: { value: '#7dd3fc' },
    });
    expect(onColorChange).toHaveBeenCalledWith('selection', '#7dd3fc');
  });

  it('width and opacity choices reach onStrokeChange, each changing only its own field', () => {
    const { onStrokeChange } = renderSection('style');
    fireEvent.change(within(boundaryGroup()).getByRole('combobox', { name: t('key.style.width') }), { target: { value: '3' } });
    expect(onStrokeChange).toHaveBeenLastCalledWith({ ...DEFAULT_STROKE_STYLE, boundaryWidth: 3 });
    fireEvent.change(within(haloGroup()).getByRole('combobox', { name: t('key.style.opacity') }), { target: { value: '0.6' } });
    expect(onStrokeChange).toHaveBeenLastCalledWith({ ...DEFAULT_STROKE_STYLE, haloOpacity: 0.6 });
  });

  it('a quick pick applies its colour; in edit mode a tap replaces that slot with the current colour', () => {
    const { onColorChange, onThemePackChange } = renderSection('style', { color: { parcels: '#123456', selection: '#ffd400' } });
    const boundary = boundaryGroup();
    fireEvent.click(within(boundary).getByRole('button', { name: t('key.style.applyPick', { n: 5, hex: DEFAULT_THEME_PACK[4] }) }));
    expect(onColorChange).toHaveBeenCalledWith('parcels', DEFAULT_THEME_PACK[4]);
    fireEvent.click(within(boundary).getByRole('button', { name: t('key.style.editPicks') }));
    fireEvent.click(within(boundary).getByRole('button', { name: t('key.style.replacePick', { n: 5, hex: DEFAULT_THEME_PACK[4] }) }));
    const next = [...DEFAULT_THEME_PACK];
    next[4] = '#123456';
    expect(onThemePackChange).toHaveBeenCalledWith(next);
  });

  it('a colour within the separation threshold of a data-layer hue shows a warning; a separated colour shows none', () => {
    renderSection('style', { color: { parcels: '#1f7a5a', selection: '#ffd400' } });
    expect(within(boundaryGroup()).getByRole('status').textContent).toBe(t('key.style.nearDataHue'));
    expect(within(haloGroup()).queryByRole('status')).toBeNull();
  });

  it('the Layers section keeps a static swatch per row, showing the chosen colour, and no colour button or palette', () => {
    const { container } = renderSection('layers', { color: { parcels: '#1f7a5a', selection: '#ffd400' } });
    const swatches = container.querySelectorAll<HTMLElement>('.map-key-swatch');
    expect(swatches.length, 'positive control: one swatch per row').toBe(2);
    const colours = Array.from(swatches).map((el) => el.style.backgroundColor);
    expect(colours, 'the parcels row shows the chosen free colour').toContain('rgb(31, 122, 90)');
    expect(colours, 'and the selection row its own').toContain('rgb(255, 212, 0)');
    expect(container.querySelector('button.map-key-swatch')).toBeNull();
    expect(container.querySelector('.map-key-palette')).toBeNull();
    // The Style section's "nothing to style" note must never leak into
    // another section. Held here so a future edit to that ternary cannot make it true.
    expect(container.querySelector('.sheet-host__note'), 'no Style note in the Layers section').toBeNull();
  });
});

describe('the Configuration bar saves and reloads a free colour, the stroke choices and a custom pack', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('save then load the ACTUAL saved bytes: colour, stroke and pack come back identical', async () => {
    const pack = ['#123456', '#abcdef', '#ffffff', '#000000', '#f97316', '#b45309', '#7dd3fc', '#0ea5e9'];
    const stroke = { boundaryWidth: 3, haloWidth: 10, haloOpacity: 0.25 };
    const color = { parcels: '#1f7a5a', selection: '#7dd3fc' };
    const { container, onTemplateLoad } = renderSection('config', { color, stroke, themePack: pack });
    const { doc } = await saveNew('inc13');
    const file = new File([JSON.stringify(doc)], 'inc13.mpky', { type: 'application/json' });
    fireEvent.change(container.querySelector('.map-key-template-file-input') as HTMLInputElement, { target: { files: [file] } });
    await waitFor(() => expect(onTemplateLoad).toHaveBeenCalled());
    const patch = onTemplateLoad.mock.calls[0][0];
    expect(patch.color).toEqual(color);
    expect(patch.stroke).toEqual(stroke);
    expect(patch.theme).toEqual(pack);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
