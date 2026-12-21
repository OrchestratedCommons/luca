// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { I18nextProvider, useTranslation } from 'react-i18next';
import i18n from './i18n';

const Probe = () => {
  const { t } = useTranslation('common');
  return <span>{t('nav.lists')}</span>;
};

describe('I18nextProvider', () => {
  it('renders translated English copy through provider context', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <Probe />
      </I18nextProvider>,
    );

    expect(screen.getByText('Lists')).toBeTruthy();
  });
});
