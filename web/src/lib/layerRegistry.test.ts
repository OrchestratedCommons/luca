// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import {
  assertSelfContainedSource,
  isLayerValidated,
  buildLayerRegistry,
  gridLayerIdOf,
  registryIdOfGrid,
  LAYER_HUE,
  ALERTS_HIGH_HUE,
  ALERTS_DENSITY_HUE,
} from './layerRegistry';
import { backendRenderLayerHues } from '../test/backendVocabSources';

describe('layerRegistry', () => {
  it('rejects forbidden/external hosts and accepts self-contained sources', () => {
    expect(() => assertSelfContainedSource({ kind: 'api', value: '/api/lists/demo/overlays/polygons' })).not.toThrow();
    expect(() => assertSelfContainedSource({ kind: 'data-uri', value: 'data:image/png;base64,AAAA' })).not.toThrow();

    expect(() => assertSelfContainedSource({ kind: 'api', value: 'https://tiles.globalforestwatch.org/x' })).toThrow();
    expect(() => assertSelfContainedSource({ kind: 'api', value: 'https://eoapi.gfw.org/x' })).toThrow();
    expect(() => assertSelfContainedSource({ kind: 'api', value: 'https://example.com/x' })).toThrow();
    expect(() => assertSelfContainedSource({ kind: 'api', value: '//evil.com/tiles' })).toThrow();
  });

  it('uses exact allow-list for alert validation (negative controls)', () => {
    expect(isLayerValidated('alerts', 'alerts_not_validated')).toBe(false);
    expect(isLayerValidated('alerts', 'alert_unvalidated')).toBe(false);
    expect(isLayerValidated('alerts', 'post2020_w2_validated')).toBe(false);
    expect(isLayerValidated('alerts', 'alerts_validated')).toBe(true);
    // The production state (alerts first-class) is admitted; the preview state stays out.
    expect(isLayerValidated('alerts', 'production')).toBe(true);
    expect(isLayerValidated('sbtn', 'anything')).toBe(true);
  });

  it('canonical z-order golden and failing negative controls', () => {
    const registry = buildLayerRegistry('alerts_validated');
    const byId = Object.fromEntries(registry.map((l) => [l.id, l]));

    expect(byId['pixel-jrc'].z).toBe(12);
    expect(byId['pixel-sbtn'].z).toBe(13);
    expect(byId['pixel-alerts'].z).toBe(14);
    expect(byId['pixel-tcl'].z).toBe(15);
    expect(byId['parcels'].z).toBe(20);
    expect(byId['selection'].z).toBe(40);

    expect(byId['pixel-jrc'].z).toBeLessThan(byId['pixel-sbtn'].z);
    expect(byId['pixel-sbtn'].z).toBeLessThan(byId['pixel-alerts'].z);
    expect(byId['pixel-alerts'].z).toBeLessThan(byId['pixel-tcl'].z);
    expect(byId['pixel-tcl'].z).toBeLessThan(byId['parcels'].z);
    expect(byId['parcels'].z).toBeLessThan(byId['selection'].z);

    // failing negative controls against superseded order/state.
    expect(byId['pixel-sbtn'].z < byId['pixel-jrc'].z).toBe(false);
    expect(byId['pixel-tcl'].z < byId['pixel-alerts'].z).toBe(false);
  });

  it('removes the alerts vector layer while keeping explicit keyOrder for remaining vectors', () => {
    const registry = buildLayerRegistry('alerts_validated');
    const byId = Object.fromEntries(registry.map((l) => [l.id, l]));

    expect(byId['parcels'].keyOrder).toBe(5);
    expect(byId['selection'].keyOrder).toBe(7);
    expect(byId['alerts']).toBeUndefined();

    expect(byId['pixel-jrc'].keyOrder).toBeUndefined();
    expect(byId['pixel-sbtn'].keyOrder).toBeUndefined();
    expect(byId['pixel-alerts'].keyOrder).toBeUndefined();
    expect(byId['pixel-tcl'].keyOrder).toBeUndefined();
  });

  it('choropleth layer is removed from registry', () => {
    const registry = buildLayerRegistry('alerts_validated');
    expect(registry.some((l) => l.id === 'choropleth')).toBe(false);
    // The registry carries labelKey, not English. The removed layer's key
    // is the equivalent discriminator for the deleted 'Polygon metric fill' label.
    expect(registry.some((l) => (l.labelKey as string) === 'layer.choropleth')).toBe(false);
  });

  it('gridLayerIdOf throws on an unknown pixel-* id', () => {
    expect(gridLayerIdOf('pixel-sbtn')).toBe('sbtn');
    expect(gridLayerIdOf('pixel-jrc')).toBe('jrc');
    expect(gridLayerIdOf('pixel-alerts')).toBe('alerts');
    expect(gridLayerIdOf('pixel-tcl')).toBe('tcl');
    expect(registryIdOfGrid('alerts')).toBe('pixel-alerts');
    expect(() => gridLayerIdOf('pixel-unknown')).toThrow(/does not map to a known grid layer id/);
  });

  it('hue guard: the layer hue palette is the single source', () => {
    const registry = buildLayerRegistry('alerts_validated');
    const byId = Object.fromEntries(registry.map((l) => [l.id, l]));

    expect(byId['pixel-sbtn'].hue).toBe('#177e4e');
    expect(byId['pixel-jrc'].hue).toBe('#6366f1');
    expect(byId['pixel-tcl'].hue).toBe('#ff1db4');
    expect(byId['pixel-alerts'].hue).toBe('#c92a6d');
    expect(byId['parcels'].hue).toBe('#c6ec6a');
    expect(byId['selection'].hue).toBe('#ffd400');
  });

  it('the four layer hue palette values are declared once beside LAYER_HUE', () => {
    expect(LAYER_HUE.tcl).toBe('#ff1db4');
    expect(LAYER_HUE.alerts).toBe('#c92a6d');
    expect(ALERTS_HIGH_HUE).toBe('#dc6699');
    expect(ALERTS_DENSITY_HUE).toBe('#cf2f74');
  });

  it('the Python RENDER_LAYER_DEFS hues equal LAYER_HUE', () => {
    const fromPython = backendRenderLayerHues();
    // positive control: the reader parsed the real list, not an empty match
    expect(Object.keys(fromPython).length).toBe(4);
    expect(fromPython).toEqual({
      sbtn: LAYER_HUE.sbtn,
      jrc: LAYER_HUE.jrc,
      tcl: LAYER_HUE.tcl,
      alerts: LAYER_HUE.alerts,
    });
  });
});
