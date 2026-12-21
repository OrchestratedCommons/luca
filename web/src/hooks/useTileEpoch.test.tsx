// SPDX-License-Identifier: Apache-2.0

import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useTileEpoch } from './useTileEpoch';
import type { TileEpoch } from '../lib/tileEpoch';

interface Props {
  epochKey: string | null;
}

describe('useTileEpoch — one epoch per layer instance', () => {
  it('holding epochKey constant across re-renders yields the SAME epoch object and the SAME handlers reference', () => {
    const { result, rerender } = renderHook(
      ({ epochKey }: Props) => useTileEpoch(epochKey),
      { initialProps: { epochKey: 'basemap-1|loc-42' } },
    );

    const first = result.current as TileEpoch;
    expect(first).not.toBeNull();

    rerender({ epochKey: 'basemap-1|loc-42' });
    rerender({ epochKey: 'basemap-1|loc-42' });

    expect(result.current).toBe(first);
    // rleaflet/context.tsx:170-172 rebinds handler maps BY REFERENCE, so an unstable
    // handlers object would churn off/on on every render. It must be stable.
    expect(result.current!.handlers).toBe(first.handlers);
  });

  it('a changed epochKey yields a NEW zeroed epoch, and a sealed epoch is never reused', () => {
    const { result, rerender } = renderHook(
      ({ epochKey }: Props) => useTileEpoch(epochKey),
      { initialProps: { epochKey: 'epoch-A' } },
    );

    // Seal epoch A via its `load` handler.
    result.current!.handlers.load();
    expect(result.current!.snapshot().sealed).toBe(true);

    const epochA = result.current as TileEpoch;

    // A location/AOI change ⇒ a different epochKey ⇒ a brand-new zeroed epoch.
    rerender({ epochKey: 'epoch-B' });
    const epochB = result.current as TileEpoch;
    expect(epochB).not.toBe(epochA);
    expect(epochB.snapshot().sealed).toBe(false);
    expect(epochB.snapshot().started).toBe(0);

    // The old epoch's sealed state must not leak into the new AOI.
    expect(epochB.snapshot().sealed).toBe(false);
  });

  it('null epochKey returns null (no layer ⇒ no epoch), and non-null reconstructs', () => {
    const { result, rerender } = renderHook<TileEpoch | null, Props>(
      ({ epochKey }) => useTileEpoch(epochKey),
      { initialProps: { epochKey: null } },
    );
    // An absent epoch and an empty epoch are DIFFERENT facts — null must be null.
    expect(result.current).toBeNull();

    rerender({ epochKey: 'some-key' });
    expect(result.current).not.toBeNull();
    expect(result.current!.snapshot().started).toBe(0);

    rerender({ epochKey: null });
    expect(result.current).toBeNull();
  });

  it('NEGATIVE CONTROL: constructing the epoch once per MOUNT (not per epochKey) would keep the prior AOI\'s sealed epoch — the new-AOI-sealed-false assertion goes RED', () => {
    // This documents the mutant the check protects against. The hook above constructs on
    // epochKey change; the mutant would construct per mount and hold a sealed epoch.
    const { result, rerender } = renderHook(
      ({ epochKey }: Props) => useTileEpoch(epochKey),
      { initialProps: { epochKey: 'loc-1|basemap-x' } },
    );
    result.current!.handlers.load();

    rerender({ epochKey: 'loc-2|basemap-x' }); // location change
    // The assertion this test exists to enforce:
    expect(result.current!.snapshot().sealed).toBe(false);
  });

  it('NEGATIVE CONTROL: rebuilding handlers on every render would churn the rleaflet rebind — the handlers-reference stability assertion goes RED', () => {
    const { result, rerender } = renderHook(
      ({ epochKey }: Props) => useTileEpoch(epochKey),
      { initialProps: { epochKey: 'k' } },
    );
    const firstHandlers = result.current!.handlers;
    rerender({ epochKey: 'k' });
    rerender({ epochKey: 'k' });
    expect(result.current!.handlers).toBe(firstHandlers);
  });
});
