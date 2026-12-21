// SPDX-License-Identifier: Apache-2.0

// The location drawer and the run-again dialog follow the overlay keyboard rules (hooks/useModalFocus.ts):
// focus starts inside, Escape closes, and the drawer hands focus back to the control that opened it.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LocationDetailDrawer from './LocationDetailDrawer';
import RerunDialog from './RerunDialog';

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getLocationDetail: vi.fn(),
  getRerunPreview: vi.fn(),
  startRerun: vi.fn(),
}));

import { getLocationDetail, getRerunPreview } from '../api/endpoints';

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getLocationDetail).mockResolvedValue({
    location_id: 1, name: 'Location 1', total_area_ha: 100, centroid_lat: 3, centroid_lon: -72,
    post2020_wire_state: 'Complete', alerts_wire_state: 'Complete', drivers: {},
  } as any);
  vi.mocked(getRerunPreview).mockResolvedValue({
    list_id: 'L1', name: 'L', new_name: 'L (2)', location_count: 2, datasets: [], billed: [], estimate: null, price_label: '',
  } as any);
});

describe('the location drawer', () => {
  it('takes focus on open, closes on Escape and returns focus to the opener', async () => {
    const onClose = vi.fn();
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const view = render(<LocationDetailDrawer listId="demo-001" locationId={1} isOpen onClose={onClose} />);
    const dialog = document.querySelector('.drawer-overlay') as HTMLElement;
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));

    view.rerender(<LocationDetailDrawer listId="demo-001" locationId={1} isOpen={false} onClose={onClose} />);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe('the run-again dialog', () => {
  it('takes focus on open and closes on Escape', async () => {
    const onClose = vi.fn();
    render(<MemoryRouter><RerunDialog listId="L1" listName="L" onClose={onClose} /></MemoryRouter>);
    await screen.findByTestId('rerun-confirm');
    expect(screen.getByTestId('rerun-dialog').contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});
