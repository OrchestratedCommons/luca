// SPDX-License-Identifier: Apache-2.0
//
// The re-run dialog carries no locale date for naming: the preview request sends no `date_label`, the copy option
// shows the server's dateless `new_name`, and the start request body carries no date. The server owns the name; this
// dialog only renders it. The mode choice ("Update this list" / "Create a new copy") is sent as `mode`.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { RerunPreview } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getDatasetProfiles: vi.fn(() => Promise.resolve(null)),
  getRerunPreview: vi.fn(),
  startRerun: vi.fn(),
}));

import { getRerunPreview, startRerun } from '../api/endpoints';
import RerunDialog from './RerunDialog';

const SOURCE_NAME = 'Synthetic 278 plots';
const COPY_NAME = `${SOURCE_NAME} (2)`;   // the server's dateless copy name (conventional duplicate tail)
// the copy name carries regex metacharacters (the parentheses); escape before interpolating into a RegExp
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function preview(over: Partial<RerunPreview> = {}): RerunPreview {
  return {
    list_id: 'L1',
    name: SOURCE_NAME,
    new_name: COPY_NAME,
    location_count: 278,
    datasets: [
      { cfg_key: 'pixel_area', name: 'Pixel area', original: null, current: null, changed: false, billed: false },
    ],
    billed: [],
    estimate: null,
    price_label: 'AWS us-east-1 list prices',
    ...over,
  };
}

const renderDialog = () => render(
  <MemoryRouter>
    <RerunDialog listId="L1" listName={SOURCE_NAME} onClose={() => {}} onStarted={() => {}} />
  </MemoryRouter>,
);

describe('RerunDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('shows the mode choice and asks the preview without any date parameter', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview());

    renderDialog();

    expect(await screen.findByText(
      `${SOURCE_NAME} has 278 locations.`,
    )).toBeTruthy();
    // the copy option renders the server's dateless name; the dialog never appends a date
    expect(screen.getByText(new RegExp(`Make a new list, ${escapeRe(COPY_NAME)}, with the same locations`))).toBeTruthy();

    // one argument: no locale date travels with the preview request
    expect(vi.mocked(getRerunPreview).mock.calls[0]).toEqual(['L1']);
    expect(vi.mocked(getRerunPreview).mock.calls[0].length).toBe(1);
  });

  it('sends no date in the start request body (only the chosen mode)', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview());
    vi.mocked(startRerun).mockResolvedValue({ list_id: 'L2', job_id: 'J2', name: COPY_NAME, billed: [] });

    renderDialog();
    const run = (await screen.findByTestId('rerun-confirm')) as HTMLButtonElement;
    // no mode is preselected, so the run button is disabled until the user chooses
    expect(run.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    expect(run.disabled).toBe(false);
    fireEvent.click(run);

    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalled());
    const [id, body] = vi.mocked(startRerun).mock.calls[0];
    expect(id).toBe('L1');
    expect(body).toEqual({ acknowledge_cost: false, mode: 'copy' });
    expect('date_label' in (body as Record<string, unknown>)).toBe(false);
  });

  it('renders the server name exactly as returned, dateless, whatever the suffix', async () => {
    // the server returns the exact dateless name; the dialog must not append a date or anything else
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ new_name: COPY_NAME }));
    vi.mocked(startRerun).mockResolvedValue({ list_id: 'L2', job_id: 'J2', name: COPY_NAME, billed: [] });

    renderDialog();
    await screen.findByText(
      `${SOURCE_NAME} has 278 locations.`,
    );
    expect(screen.getByText(new RegExp(`Make a new list, ${escapeRe(COPY_NAME)}, with the same locations`))).toBeTruthy();
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalled());
    expect(vi.mocked(startRerun).mock.calls[0][1]).toEqual({ acknowledge_cost: false, mode: 'copy' });
  });
});
