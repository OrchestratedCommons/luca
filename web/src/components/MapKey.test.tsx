// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { scanText } from '../../scripts/check-i18n.mjs';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import MapKey from './MapKey';
import i18n from '../lib/i18n';
import { baseLayers, BuggyMapKeyNoGuard } from './MapKey.testSupport';

describe('MapKey scroll cue — the observer must see a child that ARRIVES', () => {
  // Why jsdom and not the browser lane: a browser version of this test stayed green with the
  // MutationObserver removed, because the real page is still settling and the effect re-runs on its
  // own deps. Here nothing re-renders and `ResizeObserver` is undefined, so the MutationObserver is
  // the only thing that can change the attribute. Isolation is by construction, not by timing.
  const layers = baseLayers;
  const props = {
    layers,
    visible: { 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true },
    opacity: { 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 },
    onToggle: () => {},
    onOpacityChange: () => {},
  };

  /** jsdom reports 0 for every layout metric, so the box is stubbed on the element itself. */
  function stub(el: HTMLElement, scrollHeight: number, clientHeight: number) {
    Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
    Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  }

  it('a child appended AFTER mount updates data-scroll — absent, then present, then absent', async () => {
    expect(typeof ResizeObserver, 'this test relies on jsdom having no ResizeObserver; if that '
      + 'changes the isolation is gone and this guard must be rebuilt').toBe('undefined');

    const { container, unmount } = render(<MapKey {...props} />);
    const body = container.querySelector('.map-key-body') as HTMLElement;
    expect(body, 'the body is the scroller').toBeTruthy();

    // Nothing hidden: the cue must be absent. Asserting presence after a change would also pass on an
    // observer that never fired, because it was already present; only a transition discriminates.
    stub(body, 100, 100);
    body.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 20));
    expect(body.getAttribute('data-scroll'), 'nothing beyond either edge').toBe('');

    // Content grows because a child arrives. No resize, no re-render, no dependency moves.
    stub(body, 400, 100);
    const late = document.createElement('div');
    late.textContent = 'late arrival';
    body.appendChild(late);
    await new Promise((r) => setTimeout(r, 60));
    expect(body.getAttribute('data-scroll'),
      'a cue whose observer set was fixed at effect time would still read empty here')
      .toBe('bottom');

    // And back, so the observer is shown to work in both directions.
    stub(body, 100, 100);
    late.remove();
    await new Promise((r) => setTimeout(r, 60));
    expect(body.getAttribute('data-scroll'), 'removing it must take the cue away again').toBe('');
    unmount();
  });

  it('reports the far edge once scrolled, and both edges in the middle', async () => {
    const { container, unmount } = render(<MapKey {...props} />);
    const body = container.querySelector('.map-key-body') as HTMLElement;
    stub(body, 400, 100);

    Object.defineProperty(body, 'scrollTop', { value: 0, configurable: true, writable: true });
    body.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 20));
    expect(body.getAttribute('data-scroll')).toBe('bottom');

    (body as unknown as { scrollTop: number }).scrollTop = 150;
    body.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 20));
    expect(body.getAttribute('data-scroll'), 'content above and below').toBe('top bottom');

    (body as unknown as { scrollTop: number }).scrollTop = 300;
    body.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 20));
    expect(body.getAttribute('data-scroll'),
      'at the end the bottom cue must be GONE — a fade here promises content that does not exist')
      .toBe('top');
    unmount();
  });
});

describe('MapKey', () => {
  it('renders one row per layer with toggle, swatch, and label', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    expect(container.querySelectorAll('.map-key-row')).toHaveLength(4);
    expect(screen.getByLabelText('Toggle SBTN pixel window')).toBeTruthy();
    expect(screen.getByText('Selection halo')).toBeTruthy();
    expect(container.querySelectorAll('.map-key-swatch')).toHaveLength(4);
  });

  it('renders map-key catalog strings from i18n', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    expect(screen.getByRole('group', { name: 'Map key' })).toBeTruthy();
    expect(screen.getByText(i18n.t('key.confidenceSubkeyTitle', { ns: 'map' }))).toBeTruthy();
    expect(screen.getByText('Alerts hue & confidence key')).toBeTruthy();
    expect(screen.getByText(i18n.t('key.confidenceDisclosure', { ns: 'map' }))).toBeTruthy();
    // The preview footnote is gone.
    expect(container.querySelector('.map-key-footnote')).toBeNull();
  });

  it('renders translated layer labels in es locale', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    render(
      <I18nextProvider i18n={esI18n}>
        <MapKey
          layers={baseLayers}
          visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
          opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
          onToggle={() => {}}
          onOpacityChange={() => {}}
        />
      </I18nextProvider>,
    );

    const label = i18n.t('layer.pixelSbtn', { ns: 'map', lng: 'es' });
    expect(screen.getByText(label)).toBeTruthy();
    // The aria-label is catalog-driven too, so it is asserted through the catalog rather than the old
    // hardcoded `Toggle ${label}`.
    expect(screen.getByLabelText(i18n.t('key.toggleLayer', { ns: 'map', lng: 'es', label }))).toBeTruthy();
  });

  // MapKey aria-labels are externalized and translated: both aria-labels used to be hardcoded
  // English in every locale.

  it('the layer checkbox aria-label is the es catalog value, not English "Toggle …"', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });
    const { container } = render(
      <I18nextProvider i18n={esI18n}>
        <MapKey
          layers={baseLayers}
          visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
          opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
          onToggle={() => {}}
          onOpacityChange={() => {}}
        />
      </I18nextProvider>,
    );

    const esLabel = i18n.t('layer.pixelSbtn', { ns: 'map', lng: 'es' });
    const expected = i18n.t('key.toggleLayer', { ns: 'map', lng: 'es', label: esLabel });

    const toggle = Array.from(container.querySelectorAll('.map-key-toggle')).find(
      (el) => el.getAttribute('aria-label') === expected,
    );
    expect(toggle, `no checkbox with aria-label "${expected}"`).toBeTruthy();

    // Every toggle must be localized — none may still start with English "Toggle".
    for (const el of Array.from(container.querySelectorAll('.map-key-toggle'))) {
      expect(el.getAttribute('aria-label')?.startsWith('Toggle ')).toBe(false);
    }
  });

  it('the opacity range aria-label is the es catalog value, interpolated', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });
    const { container } = render(
      <I18nextProvider i18n={esI18n}>
        <MapKey
          layers={baseLayers}
          visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
          opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
          onToggle={() => {}}
          onOpacityChange={() => {}}
        />
      </I18nextProvider>,
    );

    const esLabel = i18n.t('layer.pixelSbtn', { ns: 'map', lng: 'es' });
    const expected = i18n.t('key.layerIntensity', { ns: 'map', lng: 'es', label: esLabel });

    const range = Array.from(container.querySelectorAll('.map-key-opacity')).find(
      (el) => el.getAttribute('aria-label') === expected,
    );
    expect(range, `no range with aria-label "${expected}"`).toBeTruthy();

    for (const el of Array.from(container.querySelectorAll('.map-key-opacity'))) {
      expect(el.getAttribute('aria-label')?.endsWith(' intensity')).toBe(false);
    }
  });

  it('locale-discrimination control: under en the same aria-labels are the en catalog values', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    const enLabel = i18n.t('layer.pixelSbtn', { ns: 'map', lng: 'en' });
    const toggles = Array.from(container.querySelectorAll('.map-key-toggle')).map((el) =>
      el.getAttribute('aria-label'),
    );
    const ranges = Array.from(container.querySelectorAll('.map-key-opacity')).map((el) =>
      el.getAttribute('aria-label'),
    );

    expect(toggles).toContain(i18n.t('key.toggleLayer', { ns: 'map', lng: 'en', label: enLabel }));
    expect(ranges).toContain(i18n.t('key.layerIntensity', { ns: 'map', lng: 'en', label: enLabel }));
    // ...and they differ from es, so these tests discriminate locale.
    const esLabel = i18n.t('layer.pixelSbtn', { ns: 'map', lng: 'es' });
    expect(toggles).not.toContain(i18n.t('key.toggleLayer', { ns: 'map', lng: 'es', label: esLabel }));
  });

  it('MapKey.tsx source carries no `Toggle ${` or ` intensity`` template', () => {
    const source = readFileSync(resolve(__dirname, './MapKey.tsx'), 'utf-8');
    expect(source).not.toContain('`Toggle ${');
    expect(source).not.toContain(" intensity`");
    expect(source).toContain("t('key.toggleLayer'");
    expect(source).toContain("t('key.layerIntensity'");
  });

  it('failing negative control: the detector still flags the pre-fix aria-label shape', () => {
    // If this goes quiet the guard is dead and the leak could return unseen.
    expect(scanText('aria-label={`Toggle ${layer.label}`}').map((f: { text: string }) => f.text)).toEqual([
      'Toggle',
    ]);
  });

  it('keeps expected layer order; an unvalidated label carries no trailing asterisk', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    const labels = Array.from(container.querySelectorAll('.map-key-label')).map((el) => el.textContent);
    expect(labels).toEqual(['Selection halo', 'Parcel boundaries', 'Alerts pixel window', 'SBTN pixel window']);
  });

  it('renders slider only for pixel-window layers', () => {
    render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    expect(screen.getByLabelText('SBTN pixel window intensity')).toBeTruthy();
    expect(screen.getByLabelText('Alerts pixel window intensity')).toBeTruthy();
    expect(screen.queryByLabelText('Parcel boundaries intensity')).toBeNull();
  });

  it('failing-negative-control: pre-fix (no DomEvent guard) leaks mousedown/wheel to parent', () => {
    const onToggle = vi.fn();
    const onOpacityChange = vi.fn();
    const parentMouseDown = vi.fn();
    const parentWheel = vi.fn();

    render(
      <div onMouseDown={parentMouseDown} onWheel={parentWheel}>
        <BuggyMapKeyNoGuard
          layers={baseLayers}
          visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
          opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
          onToggle={onToggle}
          onOpacityChange={onOpacityChange}
        />
      </div>,
    );

    fireEvent.click(screen.getByLabelText('Toggle Parcel boundaries'));
    expect(onToggle).toHaveBeenCalledWith('parcels');

    fireEvent.change(screen.getByLabelText('SBTN pixel window opacity'), { target: { value: '45' } });
    expect(onOpacityChange).toHaveBeenCalledWith('pixel-sbtn', 0.45);

    const key = screen.getByRole('group', { name: 'Map key' });
    fireEvent.mouseDown(key);
    fireEvent.mouseDown(screen.getByLabelText('SBTN pixel window opacity'));
    fireEvent.wheel(key);

    expect(parentMouseDown).toHaveBeenCalled();
    expect(parentWheel).toHaveBeenCalled();
  });

  it('keeps checkbox+slider callbacks working and stops mousedown/wheel propagation', () => {
    const onToggle = vi.fn();
    const onOpacityChange = vi.fn();
    const parentMouseDown = vi.fn();
    const parentWheel = vi.fn();

    render(
      <div onMouseDown={parentMouseDown} onWheel={parentWheel}>
        <MapKey
          layers={baseLayers}
          visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
          opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
          onToggle={onToggle}
          onOpacityChange={onOpacityChange}
        />
      </div>,
    );

    fireEvent.click(screen.getByLabelText('Toggle Parcel boundaries'));
    expect(onToggle).toHaveBeenCalledWith('parcels');

    fireEvent.change(screen.getByLabelText('SBTN pixel window intensity'), { target: { value: '45' } });
    expect(onOpacityChange).toHaveBeenCalledWith('pixel-sbtn', 0.45);

    const key = screen.getByRole('group', { name: 'Map key' });
    fireEvent.mouseDown(key);
    fireEvent.mouseDown(screen.getByLabelText('SBTN pixel window intensity'));
    fireEvent.wheel(key);

    expect(parentMouseDown).not.toHaveBeenCalled();
    expect(parentWheel).not.toHaveBeenCalled();
  });
});
