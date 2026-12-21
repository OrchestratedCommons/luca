// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import FormatToggle from './FormatToggle';
import i18n from '../lib/i18n';

describe('FormatToggle', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('value-locks and keeps SUMMARY localized while exposing only HECTARES/% OF LOCATION buttons', () => {
    expect(i18n.t('format.summary', { ns: 'common' })).toBe('SUMMARY');
    expect(i18n.t('format.hectares', { ns: 'common' })).toBe('HECTARES');
    expect(i18n.t('format.pctOfLocation', { ns: 'common' })).toBe('% OF LOCATION');

    render(<FormatToggle value="summary" onChange={vi.fn()} />);

    const summaryButtons = screen
      .queryAllByRole('button', { name: i18n.t('format.summary', { ns: 'common' }) })
      .filter((button) => button.classList.contains('toggle-button'));
    expect(summaryButtons).toHaveLength(0);

    expect(screen.getByRole('button', { name: i18n.t('format.hectares', { ns: 'common' }) })).toBeTruthy();

    const pctButtons = screen.getAllByRole('button', {
      name: i18n.t('format.pctOfLocation', { ns: 'common' }),
    });
    expect(pctButtons.some((button) => button.classList.contains('toggle-button'))).toBe(true);
  });

  it.each(['es', 'pt', 'fr', 'id'])('switches format labels when locale changes to %s', async (lng) => {
    const prev = i18n.language;
    const trSummary = i18n.t('format.summary', { ns: 'common', lng });
    const trHectares = i18n.t('format.hectares', { ns: 'common', lng });
    const trPct = i18n.t('format.pctOfLocation', { ns: 'common', lng });

    expect(trSummary).not.toBe('SUMMARY');
    expect(trPct).not.toBe('% OF LOCATION');

    await i18n.changeLanguage('en');
    try {
      render(
        <I18nextProvider i18n={i18n}>
          <FormatToggle value="summary" onChange={vi.fn()} />
        </I18nextProvider>,
      );

      expect(
        screen
          .queryAllByRole('button', { name: 'SUMMARY' })
          .filter((button) => button.classList.contains('toggle-button')),
      ).toHaveLength(0);

      await act(async () => {
        await i18n.changeLanguage(lng);
      });

      expect(
        screen
          .queryAllByRole('button', { name: trSummary })
          .filter((button) => button.classList.contains('toggle-button')),
      ).toHaveLength(0);
      expect(screen.getByRole('button', { name: trHectares })).toBeTruthy();

      const pctButtons = screen.getAllByRole('button', { name: trPct });
      expect(pctButtons.some((button) => button.classList.contains('toggle-button'))).toBe(true);
    } finally {
      await i18n.changeLanguage(prev || 'en');
    }
  });

  it.each(['es', 'pt', 'fr', 'id'])('MT %s downloadCsv preserves ⬇ and CSV', (lng) => {
    const value = i18n.getResource(lng, 'common', 'actions.downloadCsv') as string;
    expect(value).toContain('⬇');
    expect(value).toContain('CSV');
  });
});
