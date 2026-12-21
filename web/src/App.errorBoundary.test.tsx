// SPDX-License-Identifier: Apache-2.0

// A render error in a page shows the translated fallback inside the app chrome (the footer stays), and navigating
// to another page recovers. An unknown path inside the app shows the not-found page.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';

vi.mock('./api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api/endpoints')>()),
  getMeta: vi.fn(),
  getHealth: vi.fn(),
  getLists: vi.fn(),
  getProviderSettings: vi.fn(),
  getUploadJobStatus: vi.fn(),
}));

const crash = { on: false };
vi.mock('./components/ListsTable', () => ({
  default: () => (
    <div>
      <h1>Lists page</h1>
      <Link to="/lists/new">to new</Link>
      <Link to="/no/such/page">to nowhere</Link>
    </div>
  ),
}));
vi.mock('./components/NewListShell', () => ({
  default: () => {
    if (crash.on) throw new Error('planted render error');
    return <h1>New list page</h1>;
  },
}));
vi.mock('./components/ResultsShell', () => ({ default: () => <h1>Results page</h1> }));
vi.mock('./components/Settings', () => ({ default: () => <h1>Settings page</h1> }));
vi.mock('./components/DataSourcesFooter', () => ({ default: () => <footer>footer</footer> }));

import i18n from './lib/i18n';
import App from './App';
import * as endpoints from './api/endpoints';

// React re-reports a caught render error to the window in development; keep the planted one out of the log.
const swallowPlanted = (e: ErrorEvent) => { if (String(e.error?.message ?? '').startsWith('planted')) e.preventDefault(); };
beforeAll(() => window.addEventListener('error', swallowPlanted));
afterAll(() => window.removeEventListener('error', swallowPlanted));

const renderApp = () => render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>);

beforeEach(() => {
  crash.on = false;
  vi.mocked(endpoints.getMeta).mockResolvedValue({
    loss_years: [2021], driver_keys: [], driver_labels: {}, none_floor_ha: 0, mixed_threshold: 0,
    show_eudr_badge: false, units: {},
  } as any);
  vi.mocked(endpoints.getHealth).mockResolvedValue({ status: 'ok' } as any);
  vi.mocked(endpoints.getLists).mockResolvedValue([]);
  vi.mocked(endpoints.getProviderSettings).mockResolvedValue({ providers: [] } as any);
});

describe('the app error boundary', () => {
  it('a page that throws while rendering shows the fallback; the chrome stays; going back recovers', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    crash.on = true;
    renderApp();
    fireEvent.click(await screen.findByText('to new'));
    expect((await screen.findByTestId('page-error-fallback')).textContent)
      .toContain(i18n.t('state.renderFailedTitle', { ns: 'common' }));
    expect(screen.getByText('footer')).toBeTruthy();
    fireEvent.click(screen.getByText(i18n.t('state.backToLists', { ns: 'common' })));
    expect(await screen.findByText('Lists page')).toBeTruthy();
    expect(screen.queryByTestId('page-error-fallback')).toBeNull();
    consoleError.mockRestore();
  });

  it('an unknown path shows the not-found page with the way back', async () => {
    renderApp();
    fireEvent.click(await screen.findByText('to nowhere'));
    expect((await screen.findByTestId('route-not-found')).textContent).toContain(i18n.t('state.notFound', { ns: 'common' }));
  });
});
