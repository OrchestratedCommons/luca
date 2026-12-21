// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AppShell from './AppShell';

describe('AppShell i18n + brand pin', () => {
  it('renders nav links and the fixed English brand wordmark', () => {
    render(
      <MemoryRouter>
        <AppShell>
          <div />
        </AppShell>
      </MemoryRouter>,
    );

    expect(screen.getByText('Lists')).toBeTruthy();
    expect(screen.getByText('⚙ Settings')).toBeTruthy();

    const brand = screen.getByLabelText('LUC Analytics');
    expect(brand).toBeTruthy();
    expect(brand.tagName).toBe('A');
    expect(brand.getAttribute('aria-label')).toBe('LUC Analytics');
    expect(brand.getAttribute('href')).toBe('/');
    expect(brand.className).toContain('nav-brand-wordmark');

    const mark = brand.querySelector('svg');
    expect(mark).toBeTruthy();
    expect(mark?.getAttribute('aria-hidden')).toBe('true');

    expect(screen.getByText('LUC')).toBeTruthy();
    expect(screen.getByText('Analytics')).toBeTruthy();
  });
});
