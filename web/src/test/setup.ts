// SPDX-License-Identifier: Apache-2.0

import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { setLossYears } from '../lib/lossConfig';
import { resetSavedMapKeyTemplatesForTest } from '../lib/savedMapKeyTemplates';
import { installMemoryConfigurationFolder } from './mapConfigurationServer';
import '../lib/i18n';

// Initialize with historical defaults for deterministic test baseline
setLossYears([2021, 2022, 2023, 2024, 2025]);

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetSavedMapKeyTemplatesForTest();
  // jsdom has no app server: every test starts with an empty configuration folder of its own.
  installMemoryConfigurationFolder();
  setLossYears([2021, 2022, 2023, 2024, 2025]);
});

installMemoryConfigurationFolder();
