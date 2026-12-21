// SPDX-License-Identifier: Apache-2.0
//
// One date form across the map panel and Settings: the map panel's
// "{layer}: {date}" line and the Settings version header render the same `day(date)`.

import { createElement } from 'react';
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';

import i18n from './i18n';
import { datasetVersionLines } from './datasetVersions';
import { day } from './dataUsed';
import { versionDateWords } from '../components/SettingsVersionGroup';
import type { VizCellsLayer } from './vizgridWire';

it('version header date equals the map panel line', () => {
  const date = '2024-03-01T00:00:00Z';
  const tMap = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...(opts ?? {}) });
  const tCommon = i18n.getFixedT('en', 'common');
  const layers = [{ id: 'tcl', version_date: date, disclosure: 'pinned' }] as unknown as VizCellsLayer[];
  const line = datasetVersionLines(layers, tMap)[0].text;
  expect(line).toBe(`${tMap('vizgrid.layer.tcl')}: ${day(date)}`);
  const { container } = render(createElement('span', null, versionDateWords(tCommon as never, date, 'manifest_updatetime')));
  expect(container.textContent).toBe(day(date));
  expect(line.endsWith(container.textContent ?? '')).toBe(true);
});
