// SPDX-License-Identifier: Apache-2.0
// The EF look-back config has one client shape: MetaProvider publishes what setEfLookback stores.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MetaProvider, useMeta } from './meta';
import { getEfLookback, setEfLookback } from './lossConfig';
import { EF_PALETTE_LAST } from './efPalette';

vi.mock('../api/endpoints', () => ({ getMeta: vi.fn() }));
import { getMeta } from '../api/endpoints';

const base = { loss_years: [2021], driver_keys: [], driver_labels: {}, none_floor_ha: 0.09, mixed_threshold: 0.05, show_eudr_badge: false, units: {} };
let seen: ReturnType<typeof useMeta> = null;
const Probe = () => { seen = useMeta(); return null; };
const mount = async (ef: unknown) => {
  vi.mocked(getMeta).mockResolvedValue({ ...base, ef_lookback: ef } as never);
  render(<MetaProvider><Probe /></MetaProvider>);
  await waitFor(() => expect(seen).not.toBeNull());
};
afterEach(() => { setEfLookback(null); seen = null; vi.restoreAllMocks(); });

describe('MetaProvider EF look-back: one carrier shape', () => {
  it('unsorted years + absent palette_anchor: meta copy equals the store', async () => {
    await mount({ years: [2024, 2022, 2023], window_years: 3 });
    expect(getEfLookback()).toEqual({ years: [2022, 2023, 2024], window_years: 3, palette_anchor: 'absolute' });
    expect(seen?.ef_lookback).toEqual(getEfLookback());
  });
  it("palette_anchor 'bogus': meta copy equals the store", async () => {
    await mount({ years: [2023, 2022], window_years: 2, palette_anchor: 'bogus' });
    expect(seen?.ef_lookback).toEqual(getEfLookback());
    expect(seen?.ef_lookback?.palette_anchor).toBe('absolute');
  });
  it("palette_anchor 'latest' survives in both", async () => {
    await mount({ years: [2023, 2022], window_years: 2, palette_anchor: 'latest' });
    expect(seen?.ef_lookback).toEqual(getEfLookback());
    expect(seen?.ef_lookback?.palette_anchor).toBe('latest');
  });
  it('a ceiling-past pool leaves both null', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const last = EF_PALETTE_LAST + 1;
    await mount({ years: Array.from({ length: 20 }, (_, i) => last - 19 + i), window_years: 20 });
    expect(getEfLookback()).toBeNull();
    expect(seen?.ef_lookback).toBeNull();
  });
});
