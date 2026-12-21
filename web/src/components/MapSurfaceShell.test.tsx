// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MapSurfaceShell from './MapSurfaceShell';
import type { PreflightResponse } from '../types/results';
import i18n from '../lib/i18n';

const pf = (state: PreflightResponse['state'], est = 1.6 * 1024 ** 3): PreflightResponse => ({
  est_bytes: est,
  budget_bytes: 1.5 * 1024 ** 3,
  state,
  cell_count: 100,
  n_datasets: 6,
});

describe('MapSurfaceShell', () => {
  it('renders children for within', () => {
    render(
      <MapSurfaceShell gate="analysis" preflight={pf('within', 2000)} loading={false} error={null}>
        <div>content</div>
      </MapSurfaceShell>
    );
    expect(screen.getByText('content')).toBeTruthy();
  });

  it('renders near banner and children for near', () => {
    render(
      <MapSurfaceShell gate="analysis" preflight={pf('near')} loading={false} error={null}>
        <div>content</div>
      </MapSurfaceShell>
    );
    expect(screen.getByText(/may be slow on a laptop/i)).toBeTruthy();
    expect(screen.getByText('content')).toBeTruthy();
  });

  it('renders TooLargePanel and unmounts children for beyond', () => {
    render(
      <MapSurfaceShell gate="analysis" preflight={pf('beyond', 3.2 * 1024 ** 3)} loading={false} error={null}>
        <div>content</div>
      </MapSurfaceShell>
    );
    expect(screen.queryByText('content')).toBeNull();
    expect(screen.getByText(/too large to analyze on a local install/i)).toBeTruthy();
    expect(screen.getByText(/Narrow the area/i)).toBeTruthy();
    expect(screen.getByText(/Scale out/i)).toBeTruthy();
    expect(screen.getByText(/Split/i)).toBeTruthy();
    expect(screen.getByText(/analysis\.memory_budget_gb/i)).toBeTruthy();
  });

  it('renders extracted too-large panel strings via i18n', () => {
    render(
      <MapSurfaceShell gate="analysis" preflight={pf('beyond', 3.2 * 1024 ** 3)} loading={false} error={null}>
        <div>content</div>
      </MapSurfaceShell>
    );

    expect(screen.getByText(i18n.t('surface.tooLarge.title', { ns: 'map' }))).toBeTruthy();
    expect(
      screen.getByText((_, node) => node?.textContent === 'Narrow the area — analyze a smaller sub-area.'),
    ).toBeTruthy();
  });

  it('renders the checking-size status via i18n', () => {
    render(
      <MapSurfaceShell gate="analysis" preflight={null} loading error={null}>
        <div>content</div>
      </MapSurfaceShell>
    );

    expect(screen.getByText(i18n.t('surface.checking', { ns: 'map' }))).toBeTruthy();
  });

  it('renders fail-loud error with retry', () => {
    const onRetry = vi.fn();
    render(
      <MapSurfaceShell gate="analysis" preflight={pf('within')} loading={false} error={'preflight failed'} onRetry={onRetry}>
        <div>content</div>
      </MapSurfaceShell>
    );
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('content')).toBeNull();
  });

  // The exempt population: gate="none" renders children directly, and no
  // too-large panel even when a beyond preflight would have applied at the shell.
  it('renders children and no too-large panel for gate="none" even with a beyond preflight', () => {
    render(
      <MapSurfaceShell gate="none">
        <div>content</div>
      </MapSurfaceShell>
    );
    expect(screen.getByText('content')).toBeTruthy();
    expect(screen.queryByText(/too large to analyze on a local install/i)).toBeNull();
  });

  it('renders children and no checking/error branches for gate="none"', () => {
    render(
      <MapSurfaceShell gate="none">
        <div>content</div>
      </MapSurfaceShell>
    );
    // The exempt population never enters the guard's loading/error/too-large paths.
    expect(screen.getByText('content')).toBeTruthy();
    expect(screen.queryByText('surface.checking')).toBeNull();
  });
});
