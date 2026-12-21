// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { HelpInfo } from '../api/help';
import HelpMenu from './HelpMenu';

const getHelpInfo = vi.fn<() => Promise<HelpInfo>>();
vi.mock('../api/help', () => ({ getHelpInfo: () => getHelpInfo() }));

const NO_SCRIPTS: HelpInfo['install_scripts'] = { windows: null, mac_linux: null };

function info(downloads: HelpInfo['downloads'], installScripts: HelpInfo['install_scripts'] = NO_SCRIPTS): HelpInfo {
  return {
    install_scripts: installScripts,
    app_name: 'LUC Analytics',
    version: '0.9.0b0',
    build_commit: 'abc1234',
    beta: true,
    license: 'Apache-2.0',
    contact_email: 'info@orchestratedcommons.org',
    legal: ['LICENSE', 'NOTICE', 'DATA-ATTRIBUTION', 'THIRD-PARTY-NOTICES'],
    downloads,
  };
}

const NONE: HelpInfo['downloads'] = {
  amd64: { url: null, checksum_url: null },
  arm64: { url: null, checksum_url: null },
};

const GuideProbe = () => <div data-testid="guide-route">{JSON.stringify(useLocation().state)}</div>;

function renderMenu() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <HelpMenu />
      <Routes>
        <Route path="/" element={<div />} />
        <Route path="/guide" element={<GuideProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

function openMenu() {
  fireEvent.click(screen.getByTestId('help-menu-button'));
}

beforeEach(() => {
  getHelpInfo.mockReset();
  getHelpInfo.mockResolvedValue(info(NONE));
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('HelpMenu', () => {
  it('renders a "?" menu button with an accessible label and the three items', () => {
    renderMenu();
    const button = screen.getByRole('button', { name: 'Help (?)' });
    expect(button.textContent).toBe('?');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');

    openMenu();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const items = screen.getAllByRole('menuitem').map((el) => el.textContent);
    expect(items).toEqual(['About', 'User guide', 'Downloads']);
  });

  it('localizes the label and the items', async () => {
    await i18n.changeLanguage('es');
    renderMenu();
    expect(screen.getByRole('button', { name: 'Ayuda (?)' })).toBeTruthy();
    openMenu();
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Acerca de', 'Guía del usuario', 'Descargas']);
  });

  it('is keyboard operable: arrows move, Escape closes and returns focus', () => {
    renderMenu();
    const button = screen.getByTestId('help-menu-button');
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    const items = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1], { key: 'End' });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(items[2], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(items[2], { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('ArrowUp on the button opens the menu on the last item', () => {
    renderMenu();
    fireEvent.keyDown(screen.getByTestId('help-menu-button'), { key: 'ArrowUp' });
    expect(document.activeElement?.textContent).toBe('Downloads');
  });

  it('User guide opens the guide page', () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'User guide' }));
    // The guide page reads this state and moves focus to its heading (GuidePage.test pins that side).
    expect(screen.getByTestId('guide-route').textContent).toBe('{"focusGuide":true}');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('About shows the version, build, license, contact and the beta label', async () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'About' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('About LUC Analytics');
    await waitFor(() => expect(screen.getByTestId('help-version').textContent).toBe('0.9.0b0'));
    expect(screen.getByTestId('help-build').textContent).toBe('abc1234');
    expect(screen.getByTestId('help-license').textContent).toBe('Apache-2.0');
    expect(screen.getByTestId('help-beta').textContent).toBe('Beta');
    expect(screen.getByTestId('help-wri-note').textContent).toBe(
      'Not supported by WRI. LUC Analytics is an independent project. World Resources Institute (WRI) does not endorse, support or maintain it. Send inquiries and bugs to info@orchestratedcommons.org (note that there is no support commitment).',
    );
    expect(screen.getByRole('link', { name: 'info@orchestratedcommons.org' }).getAttribute('href')).toBe('mailto:info@orchestratedcommons.org');
    expect(screen.getByRole('link', { name: 'Third-party notices' }).getAttribute('href')).toBe('/legal/THIRD-PARTY-NOTICES');
  });

  it('About is localized; the app name is not', async () => {
    getHelpInfo.mockResolvedValue({ ...info(NONE), build_commit: 'unknown' });
    await i18n.changeLanguage('fr');
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'À propos' }));
    await waitFor(() => expect(screen.getByTestId('help-beta').textContent).toBe('Version bêta'));
    expect(screen.getByRole('dialog').textContent).toContain('À propos de LUC Analytics');
    expect(screen.getByTestId('help-build').textContent).toBe('non enregistrée');
  });

  it('Downloads shows the not-configured note when no link is set', async () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Downloads' }));
    await waitFor(() => expect(screen.getAllByText('No download link is set for this build.')).toHaveLength(3));
    expect(screen.queryByRole('link', { name: 'Download the image file' })).toBeNull();
  });

  it('Downloads shows the not-configured note in the UI language', async () => {
    await i18n.changeLanguage('id');
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unduhan' }));
    await waitFor(() => expect(screen.getAllByText('Belum ada tautan unduhan untuk kompilasi ini.')).toHaveLength(3));
  });

  it('Downloads links each build to its configured URL and checksum', async () => {
    getHelpInfo.mockResolvedValue(info({
      amd64: { url: 'https://example.test/amd64.tar.gz', checksum_url: 'https://example.test/amd64.tar.gz.sha256' },
      arm64: { url: 'https://example.test/arm64.tar.gz', checksum_url: null },
    }));
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Downloads' }));
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Download the image file' })).toHaveLength(3));

    const row = (key: string) => screen.getByTestId(`help-download-${key}`);
    expect(row('amd64Win').querySelector('a')?.getAttribute('href')).toBe('https://example.test/amd64.tar.gz');
    expect(row('amd64Mac').querySelector('a')?.getAttribute('href')).toBe('https://example.test/amd64.tar.gz');
    expect(row('arm64').querySelector('a')?.getAttribute('href')).toBe('https://example.test/arm64.tar.gz');
    const checks = screen.getAllByRole('link', { name: 'Check file (SHA-256)' }).map((a) => a.getAttribute('href'));
    expect(checks).toEqual(['https://example.test/amd64.tar.gz.sha256', 'https://example.test/amd64.tar.gz.sha256']);
    for (const a of screen.getAllByRole('link', { name: 'Download the image file' })) {
      expect(a.getAttribute('rel')).toContain('noopener');
    }
    expect(screen.queryByText('No download link is set for this build.')).toBeNull();
  });

  it('Downloads says the install scripts are in the download folder when no script link is set', async () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Downloads' }));
    await screen.findByText('install-luca.ps1 is in the download folder.');
    expect(screen.getByText('install-luca.sh is in the download folder.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Install or upgrade with one command' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Download install-luca/ })).toBeNull();
  });

  it('Downloads links each install script to its configured URL, in the UI language', async () => {
    getHelpInfo.mockResolvedValue(info(NONE, { windows: 'https://example.test/install-luca.ps1', mac_linux: null }));
    await i18n.changeLanguage('pt');
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Baixar o aplicativo' }));
    const link = await screen.findByRole('link', { name: 'Baixar install-luca.ps1' });
    expect(link.getAttribute('href')).toBe('https://example.test/install-luca.ps1');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(screen.getByTestId('help-script-mac_linux').textContent).toContain('install-luca.sh está na pasta de download.');
    expect(screen.getByText('Verificar o script (opcional, recomendado)')).toBeTruthy();
    expect(screen.queryByTestId('help-script-run-mac_linux')).toBeNull();
  });

  it('Downloads shows a copy-paste command and a verify-first pair for each configured script', async () => {
    getHelpInfo.mockResolvedValue(info(NONE, {
      windows: 'https://example.test/install-luca.ps1',
      mac_linux: 'https://example.test/install-luca.sh',
    }));
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Downloads' }));
    const mac = await screen.findByTestId('help-script-run-mac_linux');
    expect(mac.textContent).toBe("curl -fsSL 'https://example.test/install-luca.sh' -o install-luca.sh && bash install-luca.sh");
    expect(screen.getByTestId('help-script-verify-mac_linux').textContent).toContain('shasum -a 256 install-luca.sh');
    expect(screen.getByTestId('help-script-run-windows').textContent).toContain("Invoke-WebRequest -UseBasicParsing 'https://example.test/install-luca.ps1'");
    expect(screen.getByTestId('help-script-verify-windows').textContent).toContain('Get-FileHash');
    expect(screen.getByTestId('help-script-verify-run-windows').textContent).toBe('powershell -ExecutionPolicy Bypass -File .\\install-luca.ps1');
    expect(screen.getAllByText('Verify the script (optional, recommended)')).toHaveLength(2);
  });

  it('a dialog closes with Escape and focus returns to the "?" button', async () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Downloads' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('help-menu-button'));
  });

  it('a failed load shows a localized message', async () => {
    getHelpInfo.mockRejectedValue(new Error('boom'));
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Downloads' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The download links could not be loaded.');
  });
});
