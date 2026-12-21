// SPDX-License-Identifier: Apache-2.0

// The `substituted` disclosure arm of MapLayers: the banner is driven by `vizgrid.substituted` ALONE, it is
// never suppressed by `coarseNoticeRetired`, and it never carries a dismiss control.
//
// Why this file exists: no other test renders MapLayers with `substituted: true` and reads the banner this
// component owns (`[data-coarse-tier-disclosure]`; MapView's own `.map-grid-disclosure[data-vizgrid-substituted]`
// is a DIFFERENT node), so the arm could be dead code. The arm must also not be gated on `servedFactor != null`,
// which would drop the statement whenever a refresh superseded the response even though the coarsened cells
// were still drawn.
//
// The controls are the point: the generic branch (the same banner, no substitution) IS dismissible and
// IS removed by `coarseNoticeRetired`, so the "never suppressed / no dismiss" assertions below are
// discriminating rather than vacuous. The harness zoom (5) is below the coarsest ENABLED default band
// (agg 125, zoom_min 9), which is what makes `coarseBelow` TRUE here; without it the generic-branch
// controls would be absent for a reason nobody stated.

import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import MapLayers from './MapLayers';

vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => 5,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => <div />,
  Circle: () => <div />,
  Rectangle: () => <div />,
}));

function renderMapLayers(props: Record<string, unknown>) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MapLayers surface="location" parityState="alerts_validated" {...(props as any)} />
    </I18nextProvider>,
  );
}

/**
 * The banner MapLayers owns, never MapView's own banner.
 */
const banner = () => document.querySelector('[data-coarse-tier-disclosure]');
const bannerText = () => document.querySelector('.map-composite-downsampled-text')?.textContent ?? null;
const dismiss = () => document.querySelector('.map-composite-downsampled-dismiss');

describe('the substituted disclosure states the FACT, is never suppressed and is never dismissible', () => {
  // Controls first: both flags must DO something, or the assertions below prove nothing.
  it('CONTROL: the generic coarse notice renders WITH a dismiss control, and `coarseNoticeRetired` removes that branch', () => {
    const a = renderMapLayers({ vizgrid: { factor: 8, chunks: {} } });
    expect(banner(), 'positive control: the generic branch renders this banner at all').toBeTruthy();
    expect(bannerText()).toBe(i18n.t('surface.downsampled', { ns: 'map' }));
    expect(dismiss(), 'the generic branch owns the dismiss control').toBeTruthy();
    a.unmount();

    const b = renderMapLayers({ vizgrid: { factor: 8, chunks: {} }, coarseNoticeRetired: true });
    expect(banner(), 'the retired flag really does suppress the GENERIC branch').toBeNull();
    b.unmount();
  });

  // `substituted: true`, with and without `coarseNoticeRetired`: banner present, NO dismiss.
  it('`substituted: true` shows the banner with the served ratio and NO dismiss control', () => {
    const view = renderMapLayers({ vizgrid: { factor: 64, servedFactor: 64, chunks: {}, substituted: true } });
    expect(banner()).toBeTruthy();
    expect(bannerText()).toBe(i18n.t('surface.substituted', { ns: 'map', ratio: '64' }));
    expect(bannerText()).toBe('Coarsened to fit the budget \u2014 64x source');
    expect(dismiss(), 'a data-integrity statement carries no control that can erase it').toBeNull();
    view.unmount();
  });

  it('`coarseNoticeRetired: true` does NOT suppress `substituted: true` (it retires only the generic branch)', () => {
    const view = renderMapLayers({
      vizgrid: { factor: 64, servedFactor: 64, chunks: {}, substituted: true },
      coarseNoticeRetired: true,
    });
    expect(banner(), 'the substitution fact survives the retirement that removed the generic banner').toBeTruthy();
    expect(bannerText()).toBe(i18n.t('surface.substituted', { ns: 'map', ratio: '64' }));
    expect(dismiss()).toBeNull();
    view.unmount();
  });

  // A WITHHELD served factor still states the fact, honestly, and is still not suppressible.
  it('`substituted: true` with a null servedFactor shows `surface.substitutedUnavailable`, not nothing and not the generic copy', () => {
    const view = renderMapLayers({ vizgrid: { factor: 8, servedFactor: null, chunks: {}, substituted: true } });
    expect(banner(), 'the fact is stated even though the number is withheld').toBeTruthy();
    expect(bannerText()).toBe(i18n.t('surface.substitutedUnavailable', { ns: 'map' }));
    expect(bannerText()).not.toBe(i18n.t('surface.downsampled', { ns: 'map' }));
    expect(dismiss()).toBeNull();
    view.unmount();
  });

  it('the unavailable-ratio statement also survives `coarseNoticeRetired: true`', () => {
    const view = renderMapLayers({
      vizgrid: { factor: 8, servedFactor: null, chunks: {}, substituted: true },
      coarseNoticeRetired: true,
    });
    expect(banner()).toBeTruthy();
    expect(bannerText()).toBe(i18n.t('surface.substitutedUnavailable', { ns: 'map' }));
    expect(dismiss()).toBeNull();
    view.unmount();
  });

  // The arm is NOT dead code: the prop is the only switch, so a false/absent field falls to the generic branch.
  it('the arm is driven by the prop alone — `substituted: false` falls back to the generic branch', () => {
    const view = renderMapLayers({ vizgrid: { factor: 8, servedFactor: 8, chunks: {}, substituted: false } });
    expect(bannerText()).toBe(i18n.t('surface.downsampled', { ns: 'map' }));
    expect(dismiss(), 'the generic branch is the one with the control').toBeTruthy();
    view.unmount();
  });
});
