// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance, type i18n as I18nInstance } from 'i18next';
import AppShell from './AppShell';
import i18n, { resources } from '../lib/i18n';

const MT_LANGS = ['es', 'fr', 'id', 'pt'] as const;

function catalogValue(lng: string): string {
  return String(((resources as any)[lng]?.common?.language?.machineTranslatedNotice) ?? '');
}

function instanceWith(
  lng: string,
  mutate: (catalogs: any) => void = () => {},
): I18nInstance {
  const catalogs = structuredClone(resources) as any;
  mutate(catalogs);
  const inst = createInstance();
  inst.use(initReactI18next).init({
    resources: catalogs,
    lng,
    fallbackLng: 'en',
    defaultNS: 'common',
    ns: Object.keys(catalogs.en ?? {}),
    initImmediate: false,
    interpolation: { escapeValue: false },
    returnNull: false,
    returnEmptyString: false,
    react: { useSuspense: false },
  });
  return inst;
}

function renderShell(inst: I18nInstance) {
  return render(
    <I18nextProvider i18n={inst}>
      <MemoryRouter>
        <AppShell>
          <div />
        </AppShell>
      </MemoryRouter>
    </I18nextProvider>,
  );
}

beforeEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

describe('machine-translation notice', () => {
  it.each(MT_LANGS)('%s shows the notice with that language catalog text', (lng) => {
    renderShell(instanceWith(lng));
    const notice = screen.getByTestId('mt-notice');
    expect(notice.textContent).toBe(catalogValue(lng));
    expect(notice.textContent).not.toBe(catalogValue('en'));
  });

  it('English shows no notice', () => {
    renderShell(instanceWith('en'));
    expect(screen.queryByTestId('mt-notice')).toBeNull();
  });

  it('switching en -> es -> en shows then hides the notice without a reload', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <AppShell>
            <div />
          </AppShell>
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect(screen.queryByTestId('mt-notice')).toBeNull();

    const selector = screen.getByRole('combobox');
    fireEvent.change(selector, { target: { value: 'es' } });
    await waitFor(() => {
      expect(screen.getByTestId('mt-notice').textContent).toBe(catalogValue('es'));
    });

    fireEvent.change(selector, { target: { value: 'en' } });
    await waitFor(() => {
      expect(screen.queryByTestId('mt-notice')).toBeNull();
    });
  });

  it('is persistent: no close control and stays after a re-render', () => {
    const inst = instanceWith('es');
    const { rerender } = renderShell(inst);
    const notice = screen.getByTestId('mt-notice');
    expect(notice.querySelector('button')).toBeNull();
    expect(screen.queryByRole('button', { name: /close|dismiss/i })).toBeNull();

    rerender(
      <I18nextProvider i18n={inst}>
        <MemoryRouter>
          <AppShell>
            <div />
          </AppShell>
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect(screen.getByTestId('mt-notice').textContent).toBe(catalogValue('es'));
  });

  it('negative control: _meta.mt false in es hides the notice', () => {
    const inst = instanceWith('es', (catalogs) => {
      catalogs.es.common._meta.mt = false;
    });
    renderShell(inst);
    expect(screen.queryByTestId('mt-notice')).toBeNull();
  });
});
