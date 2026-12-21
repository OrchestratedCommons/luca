// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { setLossYears } from '../lib/lossConfig';
import i18n from '../lib/i18n';
import LossYearsSelector from './LossYearsSelector';

describe('LossYearsSelector', () => {
  beforeEach(() => {
    setLossYears([2021, 2022, 2023, 2024, 2025]);
  });

  it('renders the All button via common.actions.all', () => {
    render(<LossYearsSelector selected={[]} onChange={() => {}} />);

    expect(
      screen.getByRole('button', { name: i18n.t('actions.all', { ns: 'common' }) }),
    ).toBeTruthy();
  });

  it.each(['es', 'pt', 'fr', 'id'])('All label is translated for %s', (lng) => {
    expect(i18n.t('actions.all', { ns: 'common', lng })).not.toBe(
      i18n.t('actions.all', { ns: 'common', lng: 'en' }),
    );
  });

  it('locks the trimmed EN loss-years filter label (no year-range parenthetical)', () => {
    expect(i18n.t('lossYears.filterLabel', { ns: 'common' })).toBe('Filter Loss Years:');
    expect(i18n.t('lossYears.filterLabel', { ns: 'common' })).not.toMatch(/\(\d{4}-\d{4}\)/);
  });

  it('renders the trimmed filter label in the DOM', () => {
    render(<LossYearsSelector selected={[]} onChange={() => {}} />);
    expect(screen.getByText(/Filter Loss Years:/)).toBeTruthy();
  });

  it('does not render a (YYYY-YYYY) year range in the label', () => {
    render(<LossYearsSelector selected={[2021]} onChange={() => {}} />);
    expect(screen.queryByText(/\(2021-2025\)/)).toBeNull();
  });

  it.each(['es', 'pt', 'fr', 'id'])('loss-years filter label is translated for %s', (lng) => {
    const v = i18n.t('lossYears.filterLabel', { ns: 'common', lng });
    expect(v).toBeTruthy();
    expect(v).not.toBe(i18n.t('lossYears.filterLabel', { ns: 'common', lng: 'en' }));
  });
});

describe('LossYearsSelector non-EN render proof', () => {
  beforeEach(() => {
    setLossYears([2021, 2022, 2023, 2024, 2025]);
  });

  it('renders localized All label in DOM via es i18n provider instance', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    render(
      <I18nextProvider i18n={esI18n}>
        <LossYearsSelector selected={[]} onChange={() => {}} />
      </I18nextProvider>,
    );

    expect(
      screen.getByRole('button', { name: i18n.t('actions.all', { ns: 'common', lng: 'es' }) }),
    ).toBeTruthy();
  });

  it('renders localized loss-years filter label in DOM via es i18n provider instance', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });
    render(
      <I18nextProvider i18n={esI18n}>
        <LossYearsSelector selected={[]} onChange={() => {}} />
      </I18nextProvider>,
    );
    expect(screen.getByText(/Filtrar años de pérdida:/)).toBeTruthy();
  });
});
