// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  probeTileFailure,
  tileUrlForCoords,
  type ProbeFetch,
  type ProbeFetchResponse,
} from './basemapProbe';

const jsonResponse = (status: number, body: unknown): ProbeFetch => {
  return async (url: string): Promise<ProbeFetchResponse> => {
    void url;
    return {
      status,
      json: async () => body,
    };
  };
};

const textResponse = (status: number, text: string): ProbeFetch => {
  return async (url: string): Promise<ProbeFetchResponse> => {
    void url;
    return {
      status,
      json: async () => {
        throw new SyntaxError(`Unexpected token in JSON: ${text}`);
      },
    };
  };
};

const rejecting = (error: Error): ProbeFetch => {
  return async (url: string): Promise<ProbeFetchResponse> => {
    void url;
    throw error;
  };
};

describe('probeTileFailure', () => {
  it('rejects unknown 404 codes', async () => {
    await expect(
      probeTileFailure('/u', jsonResponse(404, {
        detail: { code: 'UNKNOWN_PROVIDER', message: 'unknown provider' },
      })),
    ).resolves.toBe('error');
  });

  it('rejects 502 + TILE_UNAVAILABLE', async () => {
    await expect(
      probeTileFailure('/u', jsonResponse(502, {
        detail: { code: 'TILE_UNAVAILABLE', message: 'upstream unavailable' },
      })),
    ).resolves.toBe('error');
  });

  it('rejects 400 + matching code (status conjunct is required)', async () => {
    await expect(
      probeTileFailure('/u', jsonResponse(400, {
        detail: { code: 'NO_COVERAGE', message: 'no acquisition' },
      })),
    ).resolves.toBe('error');
  });

  it('rejects 200 + matching code (status conjunct is required)', async () => {
    await expect(
      probeTileFailure('/u', jsonResponse(200, {
        detail: { code: 'NO_COVERAGE' },
      })),
    ).resolves.toBe('error');
  });

  it('maps network rejection to error (never throws)', async () => {
    await expect(
      probeTileFailure('/u', rejecting(new TypeError('Failed to fetch'))),
    ).resolves.toBe('error');
  });

  it('maps non-JSON 404 body to error (never throws)', async () => {
    await expect(
      probeTileFailure('/u', textResponse(404, 'Not Found')),
    ).resolves.toBe('error');
  });

  it('rejects valid JSON with wrong body shape', async () => {
    await expect(
      probeTileFailure('/u', jsonResponse(404, { code: 'NO_COVERAGE' })),
    ).resolves.toBe('error');
  });

  it('uses raw fetch (no api/client helper import)', () => {
    const src = readFileSync(resolve(__dirname, './basemapProbe.ts'), 'utf-8');
    expect(src).not.toMatch(/fetchJson|api\/client/);
  });

  it('CDSE emits the provider-neutral NO_COVERAGE code, read by the probe', async () => {
    // CDSE (day-granularity) returns the neutral NO_COVERAGE code; the probe maps it
    // to no-coverage. TILE_UNAVAILABLE is never no-coverage.
    await expect(
      probeTileFailure('/api/basemap/cdse/tiles/10/341/520?dates=2025-01-15', jsonResponse(404, {
        detail: { code: 'NO_COVERAGE', message: 'no acquisition' },
      })),
    ).resolves.toBe('no-coverage');

    await expect(
      probeTileFailure('/api/basemap/cdse/tiles/10/341/520?dates=2025-01-15', jsonResponse(404, {
        detail: { code: 'TILE_UNAVAILABLE', message: 'unavailable' },
      })),
    ).resolves.toBe('error');
  });
});

describe('tileUrlForCoords', () => {
  it('substitutes {z}/{x}/{y} and preserves query parameters', () => {
    const template = '/api/basemap/cdse/tiles/{z}/{x}/{y}?dates=2025-01-15';
    const coords = { z: 10, x: 341, y: 520 };
    expect(tileUrlForCoords(template, coords)).toBe('/api/basemap/cdse/tiles/10/341/520?dates=2025-01-15');
  });

  it('planted pair: does not append trailing ? when no query string exists', () => {
    const template = '/api/basemap/osm/tiles/{z}/{x}/{y}';
    const coords = { z: 10, x: 341, y: 520 };
    expect(tileUrlForCoords(template, coords)).toBe('/api/basemap/osm/tiles/10/341/520');
  });
});
