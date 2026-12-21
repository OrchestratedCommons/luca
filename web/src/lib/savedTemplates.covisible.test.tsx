// SPDX-License-Identifier: Apache-2.0
//
// Co-visible drift witness for the saved-template registry. Two renderers of the registry are
// mounted at the same time whenever the config sheet is open: the TL switch strip (always on the
// map) and the management bar (inside the config sheet). If each held a private
// `useState(getSavedMapKeyTemplates())`, a save in one would leave the other stale within a single
// interaction. That defect passes every test that renders one component at a time, so the
// witness mounts both together: a single-mount test cannot fail on this bug.
//
// The witness is armed by reverting only the `emitSavedMapKeyTemplates()` call in
// `addSavedMapKeyTemplateForTest`, which reds the behaviour assertion below while leaving the rest of the
// file untouched.

import { render, act } from '@testing-library/react';
import { useEffect } from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { MAP_KEY_TEMPLATE_KIND, MAP_KEY_TEMPLATE_VERSION, type MapKeyTemplateFile } from './mapKeyTemplate';
import { addSavedMapKeyTemplateForTest } from '../test/mapConfigurationServer';
import { useSavedTemplates } from './useSavedTemplates';

// Same shape as savedMapKeyTemplates.test.ts. The payload must be a real `.mpky` document:
// addSavedMapKeyTemplateForTest validates through the actual `parseTemplate`, so an invented object would
// be dropped and this test would pass while measuring nothing.
const payload = (overrides: Partial<MapKeyTemplateFile> = {}): MapKeyTemplateFile => ({
  kind: MAP_KEY_TEMPLATE_KIND,
  version: MAP_KEY_TEMPLATE_VERSION,
  name: 'my-config',
  savedAt: '2026-09-04T21:14:07.000Z',
  visible: { parcels: true, 'pixel-jrc': false },
  opacity: { 'pixel-jrc': 0.55 },
  showPixelBoundaries: true,
  color: { parcels: '#c6ec6a' },
  basemap: 'satellite',
  lossYears: [2021, 2022],
  alertRange: { start: '2021-01-01', end: '2022-12-31' },
  ...overrides,
});

const mounts = { strip: 0, bar: 0 };

function Surface({ id }: { id: 'strip' | 'bar' }) {
  const saved = useSavedTemplates();
  useEffect(() => {
    mounts[id] += 1;
  }, [id]);
  return <span data-testid={id}>{saved.map((e) => e.name).join(',')}</span>;
}

describe('two CO-VISIBLE surfaces read ONE registry snapshot', () => {
  beforeEach(() => {
    localStorage.clear();
    mounts.strip = 0;
    mounts.bar = 0;
    // Reset through the production path rather than a test-only backdoor: the snapshot cache
    // invalidates on emit, and a bare localStorage.clear() emits nothing, so the cache would
    // survive into the next test. A whole-storage clear is exactly what `key: null` means on a
    // StorageEvent, which the module's cross-tab listener already handles, so this line resets
    // the cache and exercises the cross-tab limb.
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
    });
  });

  it('a save in one surface reaches the OTHER co-visible surface, with no remount', () => {
    const { getByTestId } = render(
      <>
        <Surface id="strip" />
        <Surface id="bar" />
      </>,
    );
    expect(getByTestId('strip').textContent, 'both surfaces start empty').toBe('');
    expect(getByTestId('bar').textContent).toBe('');
    const mountedOnce = { ...mounts };

    // The mutation the bar performs on save — the same function, not a stand-in.
    act(() => {
      addSavedMapKeyTemplateForTest({ name: 'my-config.mpky', payload: payload() });
    });

    expect(
      getByTestId('bar').textContent,
      'the surface that saved must show the new config',
    ).toBe('my-config.mpky');
    expect(
      getByTestId('strip').textContent,
      'a save in one surface must reach the OTHER co-visible surface with no remount',
    ).toBe('my-config.mpky');
    expect(
      mounts,
      'neither surface may have remounted - a remount would make a stale snapshot look fresh and hide the defect',
    ).toEqual(mountedOnce);
  });

  it('both surfaces hold the SAME array reference, so there is one snapshot and not two equal copies', () => {
    let stripSnap: unknown = null;
    let barSnap: unknown = null;
    function Capture({ into }: { into: (v: unknown) => void }) {
      const saved = useSavedTemplates();
      into(saved);
      return null;
    }
    act(() => {
      addSavedMapKeyTemplateForTest({ name: 'shared.mpky', payload: payload({ name: 'shared' }) });
    });
    render(
      <>
        <Capture into={(v) => { stripSnap = v; }} />
        <Capture into={(v) => { barSnap = v; }} />
      </>,
    );
    expect(stripSnap, 'the snapshot must not be null').not.toBeNull();
    expect(
      stripSnap === barSnap,
      'ONE snapshot, shared by reference - two equal-but-distinct arrays would mean two sources that happen to agree',
    ).toBe(true);
  });
});
