// SPDX-License-Identifier: Apache-2.0

// Guard: the demo banner ("Demo banner text from an older server" and its four
// translations) renders on no page in any locale.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';

vi.mock('./api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api/endpoints')>()),
  getMeta: vi.fn(),
  getHealth: vi.fn(),
  getLists: vi.fn(),
  getProviderSettings: vi.fn(),
  getUploadJobStatus: vi.fn(),
}));

// The pages are stubbed: the banner used to be rendered by App above every route, so App is the subject here.
vi.mock('./components/ListsTable', () => ({ default: () => <h1>Lists page</h1> }));
vi.mock('./components/ResultsShell', () => ({ default: () => <h1>Results page</h1> }));
vi.mock('./components/NewListShell', () => ({ default: () => <h1>New list page</h1> }));
vi.mock('./components/Settings', () => ({ default: () => <h1>Settings page</h1> }));

import i18n from './lib/i18n';
import App from './App';
import * as endpoints from './api/endpoints';

const LOCALES = ['en', 'es', 'pt', 'fr', 'id'] as const;

// Distinctive fragments of the mocked server message.
const BANNER_FRAGMENTS = ['Demo banner text', 'older server'];

describe('the demo banner renders nowhere', () => {
  beforeEach(() => {
    vi.mocked(endpoints.getMeta).mockResolvedValue({
      loss_years: [2021, 2022], driver_keys: [], driver_labels: {}, none_floor_ha: 0, mixed_threshold: 0,
      show_eudr_badge: false, units: {},
    } as any);
    vi.mocked(endpoints.getHealth).mockResolvedValue({
      status: 'ok', duckdb_present: true, list_count: 0,
      message: 'Demo banner text from an older server',
      parity_state: 'post2020_w2_validated',
    } as any);
    vi.mocked(endpoints.getLists).mockResolvedValue([]);
    vi.mocked(endpoints.getProviderSettings).mockResolvedValue({ providers: [] } as any);
  });

  it.each(LOCALES)('no banner above the Lists page in %s', async (lng) => {
    const inst = i18n.cloneInstance({ lng, initImmediate: false });
    const { container } = render(
      <I18nextProvider i18n={inst}>
        <MemoryRouter initialEntries={['/']}>
          <App />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await screen.findByText('Lists page');
    // Give a health fetch (the old banner's data source) the chance to land before judging.
    await waitFor(() => expect(container.textContent).toContain('Lists page'));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector('.demo-banner')).toBeNull();
    expect(container.querySelector('[data-parity-state]')).toBeNull();
    for (const fragment of BANNER_FRAGMENTS) expect(container.textContent).not.toContain(fragment);
  });

  it('the banner copy is gone from every locale catalogue', () => {
    for (const lng of LOCALES) {
      expect(i18n.exists('demoBanner.fallback', { ns: 'lists', lng })).toBe(false);
      expect(i18n.exists('demoBanner.post2020_w2_validated', { ns: 'lists', lng })).toBe(false);
    }
  });
});
