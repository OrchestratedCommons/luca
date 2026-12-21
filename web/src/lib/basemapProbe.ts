// SPDX-License-Identifier: Apache-2.0

export type TileFailureClass = 'no-coverage' | 'error';

// Provider-neutral codes: CDSE emits these; basemapProbe reads them.
export const NO_COVERAGE_CODE = 'NO_COVERAGE';
export const TILE_UNAVAILABLE_CODE = 'TILE_UNAVAILABLE';

// The set of no-coverage wire codes (compared by equality).
const NO_COVERAGE_CODES: ReadonlySet<string> = new Set([
  NO_COVERAGE_CODE,
]);

export interface TileCoords {
  z: number;
  x: number;
  y: number;
}

export type ProbeFetchResponse = {
  status: number;
  json: () => Promise<unknown>;
};

export type ProbeFetch = (url: string) => Promise<ProbeFetchResponse>;

export function tileUrlForCoords(template: string, coords: TileCoords): string {
  return template
    .replace('{z}', String(coords.z))
    .replace('{x}', String(coords.x))
    .replace('{y}', String(coords.y));
}

export async function probeTileFailure(
  url: string,
  fetchImpl: ProbeFetch = fetch as unknown as ProbeFetch,
): Promise<TileFailureClass> {
  try {
    const res = await fetchImpl(url);
    if (res.status !== 404) {
      return 'error';
    }

    const body = await res.json() as { detail?: { code?: string } };
    return body.detail?.code !== undefined && NO_COVERAGE_CODES.has(body.detail.code) ? 'no-coverage' : 'error';
  } catch {
    return 'error';
  }
}
