// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: false,               // jsdom does not apply CSS; assert on class names, not computed colors
    // The browser lane (vitest.browser.config.ts) runs the image-content and layout tests in
    // real Chromium, and its files must NOT be picked up here: jsdom has no 2D context, so a
    // `*.browser.test.*` file would fail on canvas.getContext.
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.browser.test.{ts,tsx}'],
  },
});
