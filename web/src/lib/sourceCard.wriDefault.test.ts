// SPDX-License-Identifier: Apache-2.0
//
// A new install's main datasets read WRI online with origin "default" and no path until the first analysis. The
// card must say "WRI online, latest", never "Not set up yet"; an S3 row with another origin and no path still reads
// "Not set up yet". Original to LUC Analytics.

import type { TFunction } from 'i18next';
import { expect, it } from 'vitest';

import i18n from './i18n';
import { usingLine } from './sourceCard';
import type { SourceConfigItem } from '../types/results';

const t = i18n.getFixedT('en', 'common') as unknown as TFunction;

const row = (over: Record<string, unknown> = {}): SourceConfigItem => ({
  cfg_key: 'pixel_area',
  source_kind: 's3',
  location_origin: 'default',
  requester_pays: true,
  manifest_entry_name: 'pixel_area_zarr',
  upstream: { state: 'not_checked' },
  ...over,
}) as unknown as SourceConfigItem;

it('shows WRI online for the default row', () => {
  const source = row();
  expect(source.location).toBeUndefined();
  expect(usingLine(t, source, null)).toBe('Using: WRI online — billed per analysis');
  expect(usingLine(t, source, null)).not.toBe(t('settings.card.notSetUp'));
});

it('an s3 row with another origin and no location is still not set up', () => {
  for (const origin of ['store', 'config'] as const) {
    const source = row({ location_origin: origin });
    expect(usingLine(t, source, null)).toBe(t('settings.card.notSetUp'));
  }
});
