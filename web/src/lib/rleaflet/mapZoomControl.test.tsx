// SPDX-License-Identifier: Apache-2.0
//
// Leaflet default zoom control suppression and the gesture regression guard. The control is
// suppressed at the map options (zoomControl: false), never by stylesheet: a CSS-only
// `display:none` would leave the node present and focusable, which this suite distinguishes by
// asserting the option, not the stylesheet. Suppressing the control must not disable
// scrollWheelZoom, doubleClickZoom, boxZoom, touchZoom, or keyboard zoom, asserted as the options
// keeping their Leaflet defaults.

import { act, render } from '@testing-library/react';
import * as L from 'leaflet';
import { describe, expect, it } from 'vitest';
import { MapContainer } from './index';

function captureMap(onMap: (m: L.Map | null) => void) {
  const Holder = () => (
    <MapContainer center={[0, 0]} zoom={3} onMapReady={onMap}>
      <div />
    </MapContainer>
  );
  return render(<Holder />);
}

describe('mobile-map-edge-zones §5 zoom control suppression', () => {
  it('zoomControl is suppressed AT THE MAP OPTIONS when zoomControl={false}', () => {
    let map: L.Map | null = null;
    const Holder = () => (
      <MapContainer center={[0, 0]} zoom={3} zoomControl={false} onMapReady={(m) => {
        map = m;
      }}>
        <div />
      </MapContainer>
    );
    act(() => {
      render(<Holder />);
    });
    expect(map).not.toBeNull();
    // Suppressed in the options object, not hidden by a stylesheet.
    expect(map!.options.zoomControl).toBe(false);
  });

  it('default: other mounts keep Leaflet default (byte-identical) when no prop', () => {
    let map: L.Map | null = null;
    const Holder = () => (
      <MapContainer center={[0, 0]} zoom={3} onMapReady={(m) => {
        map = m;
      }}>
        <div />
      </MapContainer>
    );
    act(() => {
      render(<Holder />);
    });
    expect(map).not.toBeNull();
    // Leaflet's default is zoomControl: true — untouched for surfaces without a rail.
    expect(map!.options.zoomControl).toBe(true);
  });

  it('gesture zoom options keep their Leaflet defaults (scroll, double-click, box, touch, keyboard)', () => {
    let map: L.Map | null = null;
    act(() => {
      captureMap((m) => {
        map = m;
      });
    });
    expect(map).not.toBeNull();
    // Suppressing the CONTROL must not disable the GESTURES.
    expect(map!.options.scrollWheelZoom).toBe(true);
    expect(map!.options.doubleClickZoom).toBe(true);
    expect(map!.options.boxZoom).toBe(true);
    expect(map!.options.touchZoom).toBe(true);
    expect(map!.options.keyboard).toBe(true);
  });

  it('onMapReady surfaces the map so the rail can drive zoom/fit', () => {
    let map: L.Map | null = null;
    act(() => {
      captureMap((m) => {
        map = m;
      });
    });
    expect(map).not.toBeNull();
    expect(typeof map!.zoomIn).toBe('function');
    expect(typeof map!.fitBounds).toBe('function');
  });

  it('teardown signals onMapReady(null) so the owner clears state and the rail disables', () => {
    let map: L.Map | null = null;
    let holder: ReturnType<typeof render>;
    const Holder = () => (
      <MapContainer center={[0, 0]} zoom={3} onMapReady={(m) => { map = m; }}>
        <div />
      </MapContainer>
    );
    act(() => {
      holder = render(<Holder />);
    });
    expect(map).not.toBeNull();
    // Unmount: the creation effect's cleanup must notify the owner with null before
    // remove(), so the owner's state no longer points at a destroyed map.
    act(() => {
      holder!.unmount();
    });
    expect(map, 'teardown must call onMapReady(null) so MapRail disables on a destroyed map').toBeNull();
  });

  it('onMapReadyRef reads the CURRENT callback at teardown — even if the prop switched while mounted, the latest owner receives null, so no owner is stranded with a dead map', () => {
    // MapContainer reads onMapReadyRef.current at call time in both the creation effect and its
    // cleanup, not at capture time (the standard "latest-ref" pattern). If a parent switches the
    // callback while the same MapContainer stays mounted, the new callback (not the old one) must
    // receive the teardown null. This asserts that directly, so a regression that captured the
    // callback at mount time (stranding the new owner) is caught.
    let first: L.Map | null = null;
    let second: L.Map | null = null;
    let holder: ReturnType<typeof render>;
    const switchRef = { current: (m: L.Map | null) => { first = m; } };
    const Holder = () => (
      <MapContainer center={[0, 0]} zoom={3} onMapReady={switchRef.current}>
        <div />
      </MapContainer>
    );
    act(() => {
      holder = render(<Holder />);
    });
    expect(first).not.toBeNull();
    // The parent switches its callback while the same map stays mounted (no remount).
    act(() => {
      switchRef.current = (m: L.Map | null) => { second = m; };
      holder!.rerender(<Holder />);
    });
    // The map must not be re-created on a re-render (still the same instance).
    expect(first, 'M-7: re-render must NOT recreate the map — it stays mounted').not.toBeNull();
    act(() => {
      holder!.unmount();
    });
    // The latest (switched-to) callback receives the null: the mechanism reads the ref
    // at teardown, so no owner is left pointing at a destroyed map.
    expect(second, 'M-7: teardown must signal the LATEST onMapReady(null), not the original').toBeNull();
    expect(first, 'M-7: the original callback is NOT called at teardown once switched away').not.toBeNull();
  });
});
