// SPDX-License-Identifier: Apache-2.0
//
// The EF analysis attribution: the client asks the server for `analysis=ef`, and the offline fallback carries the
// emissions line and no JRC/SBTN text (the EF analysis does not read those datasets).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fallbackAttributionEntries, getAttribution } from './attribution';
import * as client from './client';

afterEach(() => vi.restoreAllMocks());

describe('attribution for the ef analysis', () => {
  it('getAttribution(list, "ef") requests analysis=ef', async () => {
    const spy = vi.spyOn(client, 'fetchJson').mockResolvedValue({} as never);
    await getAttribution('L1', 'ef');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('/api/lists/L1/attribution?analysis=ef');
  });

  it('the fallback for ef has the emissions line and no JRC/SBTN text', () => {
    const texts = fallbackAttributionEntries(new Date('2026-11-12T00:00:00Z'), 'ef').map((e) => e.text).join('\n');
    expect(texts).toContain('Emissions data');
    expect(texts).not.toMatch(/JRC|SBTN/);
    // the other analyses keep the datasets line (unchanged)
    expect(fallbackAttributionEntries(new Date('2026-11-12T00:00:00Z'), 'detail_ef').map((e) => e.text).join('\n')).toMatch(/JRC/);
  });
});
