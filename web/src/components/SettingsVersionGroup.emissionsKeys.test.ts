// SPDX-License-Identifier: Apache-2.0
//
// A version group of an emissions-factor dataset is owned by its card, so its DOM id is its key (not `legacy-<index>`).

import { describe, it, expect } from 'vitest';

import { groupId } from './SettingsVersionGroup';

describe('version group DOM ids', () => {
  it.each(['filtered_tcl_year', 'emis_co2', 'emis_ch4', 'emis_n2o', 'pixel_area'])('%s keeps its key as the id', (key) => {
    expect(groupId(key, 7)).toBe(key);
  });

  it('a folder no card owns still takes the legacy index id', () => {
    expect(groupId('old_folder', 7)).toBe('legacy-7');
  });
});
