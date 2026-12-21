// SPDX-License-Identifier: Apache-2.0
//
// A sheet's title IS its chip's name.

import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import SheetHost, { SHEET_IDS } from './sheetHost';
import i18n from '../lib/i18n';

describe('sheet titles are the chip names', () => {
  it('every sheet title equals its chip label', () => {
    for (const sheet of SHEET_IDS) {
      const { container, unmount } = render(
        <SheetHost activeSheet={sheet} panelId="p" onSheetChange={() => {}}>body</SheetHost>,
      );
      expect(container.querySelector('.sheet-host__title')?.textContent, sheet).toBe(i18n.t(`chips.${sheet}`, { ns: 'map' }));
      unmount();
    }
  });

  it('POSITIVE CONTROL: the Basemap chip name differs from the old sheet title, so the check above can fail', () => {
    expect(i18n.t('chips.basemap', { ns: 'map' })).not.toBe(i18n.t('sheet.basemap', { ns: 'map' }));
  });
});
