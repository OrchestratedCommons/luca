// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import AlertsWindowChip from './AlertsWindowChip';
import i18n from '../lib/i18n';
import type { AlertsWindowMeta } from '../types/results';
import { fmtISODate } from '../lib/format';

const WINDOW_FIXTURE: AlertsWindowMeta = {
  start_date: '2024-01-01',
  start_mode: 'auto',
  end_date: '2024-12-31',
  end_mode: 'auto',
  floor: '2024-01-01',
  stamp: '2024-12-31',
};

describe('AlertsWindowChip', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('value-locks the presets aria-label localization', () => {
    expect(i18n.t('presets.ariaLabel', { ns: 'alerts' })).toBe('Alerts range presets');
  });

  it('never captions an UNCONFIRMED end date as the latest date in the alerts data (F-1)', () => {
    render(
      <AlertsWindowChip
        window={{ ...WINDOW_FIXTURE, stamp_source: 'config' }}
        onChange={vi.fn()}
        nowProvider={() => new Date('2024-06-01T00:00:00Z')}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Alerts/ }));

    expect(screen.getByText(/could not be confirmed/i)).toBeTruthy();
    expect(screen.queryByText(/, the latest date in the alerts data\./i)).toBeNull();
  });

  it('captions a DECLARED end date as the latest date in the alerts data', () => {
    render(
      <AlertsWindowChip
        window={{ ...WINDOW_FIXTURE, stamp_source: 'declared' }}
        onChange={vi.fn()}
        nowProvider={() => new Date('2024-06-01T00:00:00Z')}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Alerts/ }));

    expect(screen.getByText(/, the latest date in the alerts data\./i)).toBeTruthy();
    expect(screen.queryByText(/could not be confirmed/i)).toBeNull();
  });

  it('captions a CUSTOM end date as the end date set for this analysis, naming the counted range', () => {
    const custom: AlertsWindowMeta = {
      ...WINDOW_FIXTURE,
      start_date: '2024-02-01',
      end_date: '2024-05-31',
      floor: '2024-01-01',
      stamp: '2024-12-31',
      stamp_source: 'custom',
    };
    render(
      <AlertsWindowChip
        window={custom}
        onChange={vi.fn()}
        nowProvider={() => new Date('2024-06-01T00:00:00Z')}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Alerts/ }));

    const caption = document.querySelector('.window-picker-popover .info-bubble')?.textContent ?? '';
    expect(caption).toContain(fmtISODate('2024-02-01'));
    expect(caption).toContain(fmtISODate('2024-05-31'));
    expect(caption).not.toContain(fmtISODate('2024-01-01'));
    expect(caption).not.toContain(fmtISODate('2024-12-31'));
    expect(caption).toMatch(/end date set for this analysis/i);
    expect(caption).not.toMatch(/latest date in the alerts data|could not be confirmed/i);
  });

  it('captions a DECLARED end with the counted start, not the floor', () => {
    const narrowedStart: AlertsWindowMeta = {
      ...WINDOW_FIXTURE,
      start_date: '2024-02-01',
      stamp_source: 'declared',
    };
    render(
      <AlertsWindowChip
        window={narrowedStart}
        onChange={vi.fn()}
        nowProvider={() => new Date('2024-06-01T00:00:00Z')}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Alerts/ }));

    const caption = document.querySelector('.window-picker-popover .info-bubble')?.textContent ?? '';
    expect(caption).toContain(fmtISODate('2024-02-01'));
    expect(caption).not.toContain(fmtISODate('2024-01-01'));
    expect(caption).toMatch(/latest date in the alerts data/i);
  });

  it('shows no caption when the end source is unknown', () => {
    render(
      <AlertsWindowChip
        window={{ ...WINDOW_FIXTURE, stamp_source: null }}
        onChange={vi.fn()}
        nowProvider={() => new Date('2024-06-01T00:00:00Z')}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Alerts/ }));

    expect(document.querySelector('.window-picker-popover .info-bubble')?.textContent ?? '').not.toMatch(
      /latest date in the alerts data|could not be confirmed|end date set for this analysis/i,
    );
  });

  it('renders presets row aria-label after opening the popover', () => {
    render(
      <AlertsWindowChip
        window={WINDOW_FIXTURE}
        onChange={vi.fn()}
        nowProvider={() => new Date('2024-06-01T00:00:00Z')}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Alerts/ }));

    expect(screen.getByLabelText(i18n.t('presets.ariaLabel', { ns: 'alerts' }))).toBeTruthy();
  });

  it('value-locks and renders localized date-range/action controls from common namespace', () => {
    expect(i18n.t('dateRange.postTcl', { ns: 'common' })).toBe('Post TCL');
    expect(i18n.t('dateRange.yearToDate', { ns: 'common' })).toBe('Year to Date');
    expect(i18n.t('actions.resetToAuto', { ns: 'common' })).toBe('Reset to Auto');
    expect(i18n.t('actions.applyRange', { ns: 'common' })).toBe('Apply range');

    render(
      <AlertsWindowChip
        window={WINDOW_FIXTURE}
        onChange={vi.fn()}
        nowProvider={() => new Date('2024-06-01T00:00:00Z')}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Alerts/ }));

    expect(screen.getByRole('button', { name: i18n.t('dateRange.postTcl', { ns: 'common' }) })).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('dateRange.yearToDate', { ns: 'common' }) })).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('actions.resetToAuto', { ns: 'common' }) })).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('actions.applyRange', { ns: 'common' }) })).toBeTruthy();
  });

  it('renders translated alerts prefix and custom suffix in es locale', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    const { rerender } = render(
      <I18nextProvider i18n={esI18n}>
        <AlertsWindowChip window={null} />
      </I18nextProvider>,
    );

    expect(screen.getByText(i18n.t('chip.alertsPrefix', { ns: 'alerts', lng: 'es' }))).toBeTruthy();

    rerender(
      <I18nextProvider i18n={esI18n}>
        <AlertsWindowChip
          window={WINDOW_FIXTURE}
          onChange={() => {}}
          nowProvider={() => new Date('2024-06-01T00:00:00Z')}
        />
      </I18nextProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Alertas/ }));
    fireEvent.change(screen.getByLabelText(i18n.t('chip.startDate', { ns: 'alerts', lng: 'es' })), { target: { value: '2024-02-01' } });
    fireEvent.change(screen.getByLabelText(i18n.t('chip.endDate', { ns: 'alerts', lng: 'es' })), { target: { value: '2024-05-01' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('actions.applyRange', { ns: 'common', lng: 'es' }) }));

    expect(screen.getByText((text) => text.includes(i18n.t('chip.customSuffix', { ns: 'alerts', lng: 'es' })))).toBeTruthy();
  });

  it.each(['es', 'pt', 'fr', 'id'])('switches controls when locale changes to %s', async (lng) => {
    const prev = i18n.language;
    const trYearToDate = i18n.t('dateRange.yearToDate', { ns: 'common', lng });
    const trResetToAuto = i18n.t('actions.resetToAuto', { ns: 'common', lng });
    const trApplyRange = i18n.t('actions.applyRange', { ns: 'common', lng });

    expect(trYearToDate).not.toBe('Year to Date');
    expect(trResetToAuto).not.toBe('Reset to Auto');
    expect(trApplyRange).not.toBe('Apply range');

    await i18n.changeLanguage('en');
    try {
      render(
        <AlertsWindowChip
          window={WINDOW_FIXTURE}
          onChange={vi.fn()}
          nowProvider={() => new Date('2024-06-01T00:00:00Z')}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Alerts/ }));
      expect(screen.getByRole('button', { name: 'Apply range' })).toBeTruthy();

      await i18n.changeLanguage(lng);

      expect(screen.getByRole('button', { name: trYearToDate })).toBeTruthy();
      expect(screen.getByRole('button', { name: trResetToAuto })).toBeTruthy();
      expect(screen.getByRole('button', { name: trApplyRange })).toBeTruthy();
    } finally {
      await i18n.changeLanguage(prev || 'en');
    }
  });

  it('T3 shows the alerts edition line with the edition date and keeps the window end text', async () => {
    await i18n.changeLanguage('en');
    expect(i18n.t('window.editionLine', { ns: 'alerts', lng: 'en', date: '2026-12-06' })).toBe('Alerts edition of 2026-12-06');
    render(
      <AlertsWindowChip
        window={{ ...WINDOW_FIXTURE, stamp_source: 'declared' }}
        onChange={vi.fn()}
        nowProvider={() => new Date('2024-06-01T00:00:00Z')}
        editionDate="2026-12-06"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Alerts/ }));

    const bubble = document.querySelector('.window-picker-popover .info-bubble')?.textContent ?? '';
    expect(bubble).toContain('Alerts edition of 2026-12-06');
    expect(bubble).toContain(i18n.t('window.dataEndCaption', {
      ns: 'alerts', floor: fmtISODate('2024-01-01'), stamp: fmtISODate('2024-12-31'),
    }));
  });

  it('T3 hides the alerts edition line when the edition date is null', async () => {
    await i18n.changeLanguage('en');
    render(
      <AlertsWindowChip
        window={{ ...WINDOW_FIXTURE, stamp_source: 'declared' }}
        onChange={vi.fn()}
        nowProvider={() => new Date('2024-06-01T00:00:00Z')}
        editionDate={null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Alerts/ }));

    const bubble = document.querySelector('.window-picker-popover .info-bubble')?.textContent ?? '';
    expect(bubble).not.toMatch(/Alerts edition/i);
    expect(bubble).toMatch(/latest date in the alerts data/i);
  });
});
