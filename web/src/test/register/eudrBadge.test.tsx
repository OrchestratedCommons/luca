// SPDX-License-Identifier: Apache-2.0

/**
 * [EUDR] Post-2020 tab badge is hidden by default but retained as a switchable backend option
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';


// Mock react-router-dom primitives used by ResultsShell.
vi.mock('react-router-dom', () => ({
  useParams: () => ({ listId: 'demo-001' }),
  useSearchParams: () => [new URLSearchParams({ tab: 'post2020' }), vi.fn()],
}));

// Mock the API module
vi.mock('../../api/endpoints', () => ({
  getLists: vi.fn(),
  getMeta: vi.fn(),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
}));

// Mock child tabs/views to keep ResultsShell rendering light
vi.mock('../../components/PostTab', () => ({
  default: () => <div data-testid="post-tab-content">Mock Post Tab</div>,
}));
vi.mock('../../components/AlertsTab', () => ({
  default: () => <div data-testid="alerts-tab-content">Mock Alerts Tab</div>,
}));

import ResultsShell from '../../components/ResultsShell';
import { MetaProvider } from '../../lib/meta';
import * as endpoints from '../../api/endpoints';
import type { ListMeta, AppMeta } from '../../types/results';

const list: ListMeta = {
  list_id: 'demo-001',
  name: 'Demo List',
  location_count: 10,
  commodity: 'Soy',
  analyses: ['post2020', 'alerts'],
  last_run: '2026-07-01T00:00:00',
  created_at: '2026-06-01T00:00:00',
};

const baseMeta: AppMeta = {
  loss_years: [2021, 2022, 2023, 2024, 2025],
  driver_keys: ['logging', 'agriculture'],
  driver_labels: { logging: 'Logging', agriculture: 'Agriculture' },
  none_floor_ha: 0.01,
  mixed_threshold: 0.5,
  show_eudr_badge: false,
  units: { area: ['ha'], radius: ['km'], buffer: ['km'] },
};

describe('EUDR-badge conditional rendering', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(endpoints.getLists).mockResolvedValue([list]);
  });

  it('with show_eudr_badge=true, the POST-2020 tab renders [EUDR]', async () => {
    vi.mocked(endpoints.getMeta).mockResolvedValue({
      ...baseMeta,
      show_eudr_badge: true,
    });

    render(
      <MetaProvider>
        <ResultsShell />
      </MetaProvider>
    );

    // Wait for lists and metadata to load
    await waitFor(() => {
      const button = screen.getByRole('button', { name: /POST-2020/ });
      expect(button).toBeTruthy();
    });

    const button = screen.getByRole('button', { name: /POST-2020/ });
    expect(button.textContent).toMatch(/\[EUDR\]/);
  });

  it('with show_eudr_badge=false (default), the POST-2020 tab does NOT render [EUDR]', async () => {
    vi.mocked(endpoints.getMeta).mockResolvedValue({
      ...baseMeta,
      show_eudr_badge: false,
    });

    render(
      <MetaProvider>
        <ResultsShell />
      </MetaProvider>
    );

    await waitFor(() => {
      const button = screen.getByRole('button', { name: /POST-2020/ });
      expect(button).toBeTruthy();
    });

    const button = screen.getByRole('button', { name: /POST-2020/ });
    expect(button.textContent).not.toMatch(/\[EUDR\]/);
  });
});
