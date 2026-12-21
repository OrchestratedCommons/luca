// SPDX-License-Identifier: Apache-2.0
//
// The browser lane: image content and layout. The jsdom suite (vitest.config.ts) has no 2D
// context and applies no CSS, so it is structurally incapable of asserting that a layer
// appears INSIDE a captured image, or where an element actually sits. This config runs the
// REAL render path in a real headless Chromium and asserts on PRODUCED IMAGE CONTENT and
// measured layout. It is intentionally a SEPARATE, minimal lane that includes ONLY
// `*.browser.test.{ts,tsx}`.
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { playwright } from '@vitest/browser-playwright';
import { epochTileFixturePlugin } from './test/epochTileFixtures';

export default defineConfig({
  // A locally served deterministic tile fixture, so a real TileLayer can load real images
  // with no network egress. Inert for every request outside the prefixed /epoch-fixture/ path.
  plugins: [react(), epochTileFixturePlugin()],
  test: {
    name: 'browser-acceptance',
    // Browser mode: real chromium, real leaflet, real html2canvas rasterisation.
    // The provider is imported as a factory from `@vitest/browser-playwright` (v4 API).
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
    },
    // ONLY the browser acceptance files — never the jsdom suite.
    include: ['src/**/*.browser.test.{ts,tsx}'],
    // Leaflet needs its real CSS for the map container/panes to lay out and for the
    // vector canvas pane to position over the tiles, so the browser lane DOES process
    // CSS (unlike the jsdom suite, which asserts on class names).
    css: true,
    // Keep each acceptance run independent and bounded; the real map settles async.
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
