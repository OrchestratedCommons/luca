// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import InfoChip from './InfoChip';
import i18n from '../lib/i18n';
import type { InfoKey } from '../lib/infoRegistry';

type InfoBodyCase = {
  id: InfoKey;
  titleKey: string;
  bodyKeys: string[];
};

const INFO_BODY_CASES: InfoBodyCase[] = [
  { id: 'post2020_sbtn', titleKey: 'info.post2020Sbtn.title', bodyKeys: ['info.post2020Sbtn.body_0', 'info.post2020Sbtn.body_1'] },
  { id: 'post2020_jrc', titleKey: 'info.post2020Jrc.title', bodyKeys: ['info.post2020Jrc.body_0', 'info.post2020Jrc.body_1'] },
  { id: 'drivers_group', titleKey: 'info.driversGroup.title', bodyKeys: ['info.driversGroup.body_0', 'info.driversGroup.body_1'] },
  { id: 'dominant_driver', titleKey: 'table.colDominantDriver', bodyKeys: ['info.dominantDriver.body_0'] },
  { id: 'alerts_columns', titleKey: 'info.alertsColumns.title', bodyKeys: ['info.alertsColumns.body_0'] },
  { id: 'alerts_date_range', titleKey: 'info.alertsDateRange.title', bodyKeys: ['info.alertsDateRange.body_0', 'info.alertsDateRange.body_1'] },
  { id: 'pct_of_location', titleKey: 'format.pctOfLocation', bodyKeys: ['info.pctOfLocation.body_0'] },
  { id: 'loss_years', titleKey: 'info.lossYears.title', bodyKeys: ['info.lossYears.body_0'] },
  { id: 'load_order_vs_id', titleKey: 'info.loadOrderVsId.title', bodyKeys: ['info.loadOrderVsId.body_0'] },
];

describe('InfoChip', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('value-locks the close button aria-label localization', () => {
    expect(i18n.t('actions.close', { ns: 'common' })).toBe('Close');
  });

  it('renders localized close aria-label when the info popover is open', () => {
    render(<InfoChip id="load_order_vs_id" />);

    fireEvent.click(screen.getByRole('button', { name: 'Order' }));

    expect(screen.getByLabelText(i18n.t('actions.close', { ns: 'common' }))).toBeTruthy();
  });

  it.each(['en', 'es', 'pt', 'fr', 'id'] as const)(
    'mounts, opens popover, and renders localized body paragraphs in %s',
    (lng) => {
      const localeI18n = i18n.cloneInstance({ lng });

      for (const { id, titleKey, bodyKeys } of INFO_BODY_CASES) {
        const { unmount } = render(
          <I18nextProvider i18n={localeI18n}>
            <InfoChip id={id} />
          </I18nextProvider>,
        );

        fireEvent.click(screen.getByRole('button', {
          name: localeI18n.t(titleKey, { ns: 'common', lng }),
        }));

        for (const bodyKey of bodyKeys) {
          expect(
            screen.getByText(localeI18n.t(bodyKey, { ns: 'common', lng })),
          ).toBeTruthy();
        }

        unmount();
      }
    },
  );

  // Behaviour-preservation control: it guards that deleting the registry's English title
  // was a pure de-duplication, not a translation regression.
  it('under es the popover title is the es catalog value, and never the English one', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });
    const esTitle = i18n.t('info.post2020Sbtn.title', { ns: 'common', lng: 'es' });
    const enTitle = i18n.t('info.post2020Sbtn.title', { ns: 'common', lng: 'en' });

    render(
      <I18nextProvider i18n={esI18n}>
        <InfoChip id="post2020_sbtn" />
      </I18nextProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: esTitle }));

    expect(screen.getByText(esTitle)).toBeTruthy();
    expect(screen.queryByText(enTitle)).toBeNull();
    expect(esTitle).not.toBe(enTitle); // the two locales genuinely differ
  });

  it('negative control: under en the same chip renders the en catalog value', () => {
    const enTitle = i18n.t('info.post2020Sbtn.title', { ns: 'common', lng: 'en' });
    const esTitle = i18n.t('info.post2020Sbtn.title', { ns: 'common', lng: 'es' });

    render(<InfoChip id="post2020_sbtn" />);
    fireEvent.click(screen.getByRole('button', { name: enTitle }));

    expect(screen.getByText(enTitle)).toBeTruthy();
    expect(screen.queryByText(esTitle)).toBeNull();
  });

  it('value-locks post2020_sbtn body_0 english source text', () => {
    expect(i18n.t('info.post2020Sbtn.body_0', { ns: 'common', lng: 'en' })).toBe('Area of tree cover loss since 1 Jan 2021 (or within your selected years) on land the SBTN Natural Lands map classifies as forest at end-2020.');
  });
});
