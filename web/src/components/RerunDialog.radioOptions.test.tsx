// SPDX-License-Identifier: Apache-2.0

// The run-again dialog renders each mode through the shared RadioOption: the radio is labelled by
// its option text, and its hint is a SEPARATE element on its own line (linked by aria-describedby), never part of
// the label. The two options therefore read as distinct choices instead of running together.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { RerunPreview } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getDatasetProfiles: vi.fn(() => Promise.resolve(null)),
  getRerunPreview: vi.fn(),
  startRerun: vi.fn(),
}));

import { getRerunPreview } from '../api/endpoints';
import RerunDialog from './RerunDialog';

const SOURCE_NAME = 'Brazil 10 plots';
const COPY_NAME = `${SOURCE_NAME} (2)`;

const preview: RerunPreview = {
  list_id: 'L1',
  name: SOURCE_NAME,
  new_name: COPY_NAME,
  location_count: 10,
  datasets: [],
  billed: [],
  estimate: null,
  price_label: 'AWS us-east-1 list prices',
};

const renderDialog = () => render(
  <MemoryRouter>
    <RerunDialog listId="L1" listName={SOURCE_NAME} onClose={() => {}} />
  </MemoryRouter>,
);

const CASES = [
  { testId: 'rerun-mode-in-place', labelKey: 'rerun.modeUpdate', hintKey: 'rerun.modeUpdateHint', vars: {} },
  {
    testId: 'rerun-mode-copy',
    labelKey: 'rerun.modeCopy',
    hintKey: 'rerun.modeCopyHint',
    vars: { newName: COPY_NAME, name: SOURCE_NAME },
  },
] as const;

describe('RerunDialog radio options', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    await i18n.changeLanguage('en');
    vi.mocked(getRerunPreview).mockResolvedValue(preview);
  });

  it.each(CASES)('$testId: the label is the option text and the hint is its own described element', async ({ testId, labelKey, hintKey, vars }) => {
    renderDialog();
    const radio = await screen.findByTestId(testId);
    const label = i18n.t(labelKey, { ns: 'lists' });
    const hint = i18n.t(hintKey, { ns: 'lists', ...vars });

    // the radio is labelled by its option text
    expect(screen.getByLabelText(label)).toBe(radio);

    // aria-describedby names exactly ONE element, and that element's text is the hint
    const describedBy = radio.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const ids = describedBy!.trim().split(/\s+/);
    expect(ids).toHaveLength(1);
    const help = document.getElementById(ids[0]);
    expect(help).toBeTruthy();
    expect(help!.textContent).toBe(hint);

    // the hint is NOT inside the label, and the label's text excludes the hint
    const labelEl = radio.closest('label');
    expect(labelEl).toBeTruthy();
    expect(labelEl!.contains(help!)).toBe(false);
    expect(labelEl!.textContent).not.toContain(hint);
    expect(labelEl!.textContent).toContain(label);
  });

  it('the two hints have different ids', async () => {
    renderDialog();
    const a = await screen.findByTestId('rerun-mode-in-place');
    const b = screen.getByTestId('rerun-mode-copy');
    const idA = a.getAttribute('aria-describedby');
    const idB = b.getAttribute('aria-describedby');
    expect(idA).toBeTruthy();
    expect(idB).toBeTruthy();
    expect(idA).not.toBe(idB);
  });

  it('each radio carries its mode value', async () => {
    renderDialog();
    expect((await screen.findByTestId('rerun-mode-in-place')).getAttribute('value')).toBe('in_place');
    expect(screen.getByTestId('rerun-mode-copy').getAttribute('value')).toBe('copy');
  });
});
