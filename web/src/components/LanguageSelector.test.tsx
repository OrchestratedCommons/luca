// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n from '../lib/i18n';
import LanguageSelector from './LanguageSelector';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('LanguageSelector', () => {
  it('renders one option per supported language and has an accessible label', () => {
    render(<LanguageSelector />);

    expect(screen.getByRole('combobox', { name: /select language/i })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'English' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Español' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Português' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Français' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Bahasa Indonesia' })).toBeTruthy();
  });

  it('localizes aria-label after language change', async () => {
    render(<LanguageSelector />);

    await i18n.changeLanguage('es');

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Seleccionar idioma' })).toBeTruthy();
    });
  });

  it('calls changeLanguage on selection', () => {
    const spy = vi.spyOn(i18n, 'changeLanguage');

    render(<LanguageSelector />);
    fireEvent.change(screen.getByRole('combobox', { name: /select language/i }), {
      target: { value: 'es' },
    });

    expect(spy).toHaveBeenCalledWith('es');
    spy.mockRestore();
  });

  it('persists to localStorage and updates active language on change', async () => {
    render(<LanguageSelector />);

    fireEvent.change(screen.getByRole('combobox', { name: /select language/i }), {
      target: { value: 'pt' },
    });

    await waitFor(() => {
      expect(localStorage.getItem('lucanalytics.language')).toBe('pt');
      expect(i18n.language).toBe('pt');
    });
  });
});
