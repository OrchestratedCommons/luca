// SPDX-License-Identifier: Apache-2.0
//
// Test helpers for the Dataset sources section: the per-dataset rows live in the one
// collapsed Advanced drawer, and every other change goes through a card's Change (the wizard).

import { fireEvent, screen, within } from '@testing-library/react';

/** Open the Advanced drawer (idempotent). */
export const openAdvanced = async (): Promise<void> => {
  const toggle = await screen.findByTestId('sources-advanced-toggle');
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
  await screen.findByTestId('sources-advanced-body');
};

/** Open the wizard of one dataset from its collapsed card; resolves to the dialog. */
export const openWizard = async (key: string): Promise<HTMLElement> => {
  const card = await screen.findByTestId(`source-card-${key}`);
  fireEvent.click(within(card).getByTestId(`source-change-${key}`));
  return screen.findByTestId(`wizard-${key}`);
};
