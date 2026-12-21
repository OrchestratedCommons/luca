// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { GuidePage as GuidePageData } from '../api/help';
import GuidePage from './GuidePage';
import { GUIDE_FOCUS_STATE } from './HelpMenu';

const getGuidePage = vi.fn<(page: string, lang: string) => Promise<GuidePageData>>();
vi.mock('../api/help', () => ({ getGuidePage: (page: string, lang: string) => getGuidePage(page, lang) }));

const PAGES = [
  { page: 'README', title: 'User guide' },
  { page: '01-install-and-start', title: 'Install and start' },
];

function renderAt(path: string, state?: unknown) {
  const [pathname, search = ''] = path.split('?');
  return render(
    <MemoryRouter initialEntries={[{ pathname, search: search && `?${search}`, state }]}>
      <Routes>
        <Route path="/guide" element={<GuidePage />} />
        <Route path="/guide/:page" element={<GuidePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(async () => {
  getGuidePage.mockReset();
  await i18n.changeLanguage('en');
});

describe('GuidePage', () => {
  it('opened from the "?" menu, moves focus to the page heading', async () => {
    getGuidePage.mockResolvedValue({ page: 'README', lang: 'en', fallback: false, markdown: '# User guide\n\nText', pages: PAGES });
    renderAt('/guide', GUIDE_FOCUS_STATE);
    const heading = await screen.findByRole('heading', { level: 1, name: 'User guide' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('opened another way, leaves focus alone', async () => {
    getGuidePage.mockResolvedValue({ page: 'README', lang: 'en', fallback: false, markdown: '# User guide\n\nText', pages: PAGES });
    renderAt('/guide');
    await screen.findByRole('heading', { level: 1, name: 'User guide' });
    expect(document.activeElement).toBe(document.body);
  });

  it('asks for the page in the UI language and lists the guide pages', async () => {
    await i18n.changeLanguage('es');
    getGuidePage.mockResolvedValue({ page: 'README', lang: 'es', fallback: false, markdown: '# Guía\n\n[Instalar](01-install-and-start.md)', pages: PAGES });
    renderAt('/guide');
    await screen.findByTestId('guide-page');
    expect(getGuidePage).toHaveBeenCalledWith('README', 'es');
    expect(screen.getByRole('navigation', { name: 'Páginas de la guía del usuario' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Install and start' }).getAttribute('href')).toBe('/guide/01-install-and-start');
    expect(screen.getByRole('link', { name: 'Instalar' }).getAttribute('href')).toBe('/guide/01-install-and-start');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('notes an English fallback in the UI language', async () => {
    await i18n.changeLanguage('pt');
    getGuidePage.mockResolvedValue({ page: '01-install-and-start', lang: 'en', fallback: true, markdown: '# Install', pages: PAGES });
    renderAt('/guide/01-install-and-start');
    expect((await screen.findByRole('note')).textContent).toBe('Esta página não está disponível no seu idioma. Ela é mostrada em inglês.');
  });

  it('?lang= picks another edition', async () => {
    getGuidePage.mockResolvedValue({ page: 'README', lang: 'fr', fallback: false, markdown: '# Guide', pages: PAGES });
    renderAt('/guide/README?lang=fr');
    await waitFor(() => expect(getGuidePage).toHaveBeenCalledWith('README', 'fr'));
    expect((await screen.findByRole('link', { name: 'Install and start' })).getAttribute('href')).toBe('/guide/01-install-and-start?lang=fr');
  });

  it('shows a localized error when the page cannot load', async () => {
    getGuidePage.mockRejectedValue(new Error('404'));
    renderAt('/guide/99-missing');
    expect(await screen.findByText('The user guide page could not be loaded.')).toBeTruthy();
  });
});
