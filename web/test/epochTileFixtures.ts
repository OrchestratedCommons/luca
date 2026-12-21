// SPDX-License-Identifier: Apache-2.0

// ═══ web/test/epochTileFixtures.ts — real-Leaflet tile fixture (node side) ═══
// The epoch tile tests need a real Leaflet `TileLayer` to genuinely fetch and decode
// tiles; the proposition under test is about Leaflet, not our code. The substrate is a
// locally served deterministic fixture. This plugin installs a small
// middleware on the vitest dev server that answers any `/epoch-fixture/{z}/{x}/{y}.png`
// request with a fixed 256x256 PNG. No live provider, no network egress from CI, and
// the fixture path is prefixed so no other request is touched.

import zlib from 'node:zlib';

/** Build a valid 256×256 RGB PNG buffer. Solid non-white colour (202,205,210). */
export function makeFixturePng(size = 256): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const crc32 = (buf: Buffer): number =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (zlib.crc32 as any)(buf) >>> 0;

  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const typeBuf = Buffer.from(type, 'ascii');
    const body = Buffer.concat([typeBuf, data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = size * 3 + 1;
  const raw = Buffer.alloc(size * stride);
  for (let y = 0; y < size; y++) {
    const row = y * stride;
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const p = row + 1 + x * 3;
      raw[p] = 202;
      raw[p + 1] = 205;
      raw[p + 2] = 210;
    }
  }

  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const FIXTURE_PNG = makeFixturePng(256);

// The raw probe path and the drawer's real tile path: the drawer's
// LocationBoundaryMap resolves the active basemap to 'osm' (getMapLayer() default), whose
// tile template is `/api/basemap/osm/tiles/{z}/{x}/{y}`. Serving that path lets the real
// boundary-map TileLayer load real fixture tiles with zero network egress, the only way
// the binding-order witness can observe the epoch counting the first batch through the
// real mount. The original prefixed path is untouched.
export const FIXTURE_PATH_RE =
  /^(\/epoch-fixture|\/api\/basemap\/osm\/tiles)\/\d+\/\d+\/\d+(\.png)?$/;

/**
 * A Vite plugin that serves the deterministic tile fixture from the dev server, so a
 * real `TileLayer` can load real images with zero network egress. Inert for every
 * request outside the prefixed fixture path.
 */
export function epochTileFixturePlugin(): {
  name: string;
  configureServer: (server: {
    middlewares: {
      use: (fn: (req: unknown, res: unknown, next: () => void) => void) => void;
    };
  }) => void;
} {
  return {
    name: 'epoch-tile-fixture',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = ((req as { url?: string }).url || '').split('?')[0];
        if (FIXTURE_PATH_RE.test(url)) {
          const r = res as {
            setHeader: (k: string, v: string) => void;
            end: (b: Buffer) => void;
          };
          r.setHeader('Content-Type', 'image/png');
          r.setHeader('Cache-Control', 'no-store');
          r.end(FIXTURE_PNG);
          return;
        }
        next();
      });
    },
  };
}
