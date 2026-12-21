// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import MapKey from './MapKey';
import i18n from '../lib/i18n';
import type { MapLayer } from '../lib/layerRegistry';

const layers: MapLayer[] = [
  {
    id: 'pixel-tcl',
    labelKey: 'layer.pixelTcl',
    type: 'pixel-window',
    hue: '#c0299b',
    visible: true,
    z: 15,
    source: { kind: 'api', value: '/api/x' },
    validated: true,
    fillOpacity: 1,
  },
];

const tclEntry = (): HTMLInputElement =>
  screen.getByRole('spinbutton', { name: /TCL pixel window intensity percent/i }) as HTMLInputElement;

const tclRange = (): HTMLInputElement =>
  screen.getByRole('slider', { name: /TCL pixel window intensity/i }) as HTMLInputElement;

function renderHarness(options?: {
  lng?: string;
  initialOpacity?: number;
  onOpacityChange?: (id: string, value: number) => void;
}) {
  const lng = options?.lng ?? 'en';
  const initialOpacity = options?.initialOpacity ?? 1;
  const onOpacityChange = options?.onOpacityChange ?? vi.fn();
  const localeI18n = i18n.cloneInstance({ lng });

  const Harness = () => {
    const [opacity, setOpacity] = useState<Record<string, number>>({ 'pixel-tcl': initialOpacity });

    const setOpacityAndSpy = (id: string, value: number) => {
      onOpacityChange(id, value);
      setOpacity((prev) => ({ ...prev, [id]: value }));
    };

    return (
      <MapKey
        layers={layers}
        visible={{ 'pixel-tcl': true }}
        opacity={opacity}
        onToggle={() => {}}
        onOpacityChange={setOpacityAndSpy}
      />
    );
  };

  render(
    <I18nextProvider i18n={localeI18n}>
      <Harness />
    </I18nextProvider>,
  );

  return { onOpacityChange, localeI18n };
}

describe('MapKey opacity integer entry', () => {
  it('commits exact integer percent from the number input', () => {
    const onOpacityChange = vi.fn();
    renderHarness({ onOpacityChange });

    fireEvent.change(tclEntry(), { target: { value: '43' } });

    expect(onOpacityChange).toHaveBeenCalledWith('pixel-tcl', 0.43);
  });

  it('slider granularity is step=1 and matches number entry', () => {
    renderHarness();

    expect(tclRange().getAttribute('step')).toBe('1');

    fireEvent.change(tclEntry(), { target: { value: '43' } });

    expect(Number(tclRange().value)).toBe(43);
  });

  it('blank draft never commits and does not move the slider', () => {
    const onOpacityChange = vi.fn();
    renderHarness({ onOpacityChange });

    fireEvent.change(tclEntry(), { target: { value: '' } });

    expect(onOpacityChange).not.toHaveBeenCalled();
    expect(tclEntry().value).toBe('');
    expect(Number(tclRange().value)).toBe(100);
  });

  it('out-of-range and non-integer values do not commit and revert on blur', () => {
    const onOpacityChange = vi.fn();
    renderHarness({ onOpacityChange });

    for (const value of ['150', '-5', '43.7', 'abc']) {
      fireEvent.change(tclEntry(), { target: { value } });
      expect(onOpacityChange).not.toHaveBeenCalled();
      fireEvent.blur(tclEntry());
      expect(tclEntry().value).toBe('100');
    }
  });

  it('blur reverts invalid draft to the last committed value', () => {
    renderHarness();

    fireEvent.change(tclEntry(), { target: { value: '7' } });
    fireEvent.change(tclEntry(), { target: { value: '77' } });
    fireEvent.change(tclEntry(), { target: { value: 'x' } });
    fireEvent.blur(tclEntry());

    expect(tclEntry().value).toBe('77');
  });

  it('slider and spinbutton names stay unique and localized', () => {
    renderHarness();

    expect(screen.getAllByRole('slider', { name: /TCL pixel window intensity/i })).toHaveLength(1);
    expect(screen.getAllByRole('spinbutton', { name: /TCL pixel window intensity percent/i })).toHaveLength(1);
    expect(tclRange().getAttribute('aria-label')).toBe('TCL pixel window intensity');
    expect(tclEntry().getAttribute('aria-label')).toBe('TCL pixel window intensity percent');

    const { localeI18n } = renderHarness({ lng: 'es' });
    const esLabel = localeI18n.t('layer.pixelTcl', { ns: 'map', lng: 'es' });
    const expected = localeI18n.t('key.layerIntensityValue', { ns: 'map', lng: 'es', label: esLabel });
    const esEntry = screen.getByRole('spinbutton', { name: expected }) as HTMLInputElement;

    expect(esEntry.getAttribute('aria-label')).toBe(expected);
  });
});
