// SPDX-License-Identifier: Apache-2.0

// The list-level CSV actions (the Post-2020 and Alerts tab buttons and the Lists table Export item) are
// offered only once the list has finished (no exports until the analysis is finished), and a refused
// download shows the translated export message, never the raw error text.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import { ApiError } from '../api/client';

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getPost2020: vi.fn(),
  getAlerts: vi.fn(),
  getLists: vi.fn(),
  getUploadJobStatus: vi.fn(),
  getListVizStatus: vi.fn(),
  getExportUrl: vi.fn(() => '/api/lists/list-1/export'),
  downloadCsv: vi.fn(() => Promise.resolve()),
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => <div data-testid="map-view" />) }));
vi.mock('./LocationDetailDrawer', () => ({ default: vi.fn(() => <div data-testid="detail-drawer" />) }));

import { downloadCsv, getAlerts, getListVizStatus, getLists, getPost2020 } from '../api/endpoints';
import PostTab from './PostTab';
import AlertsTab from './AlertsTab';
import ListsTable from './ListsTable';

const csvLabel = () => i18n.t('actions.downloadCsv', { ns: 'common' });
const incompleteHint = () => i18n.t('completeness.exportListIncomplete', { ns: 'common' });
const tabProps = {
  listId: 'list-1',
  lossYears: [2021, 2022],
  onLossYearsChange: () => {},
  alertRange: null,
  onAlertRangeChange: () => {},
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-1', rows: [] } as any);
  vi.mocked(downloadCsv).mockResolvedValue(undefined);
  vi.mocked(getPost2020).mockResolvedValue({ list_id: 'list-1', aggregate: null, rows: [] } as any);
  vi.mocked(getAlerts).mockResolvedValue({ list_id: 'list-1', window: null, aggregate: null, rows: [] } as any);
});

describe('the Post-2020 tab CSV button', () => {
  it('is disabled, with the reason, while the list is incomplete', async () => {
    render(<PostTab {...tabProps} listIncomplete />);
    const button = (await screen.findByText(csvLabel())) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe(incompleteHint());
    fireEvent.click(button);
    expect(downloadCsv).not.toHaveBeenCalled();
  });

  it('is enabled once the list is complete', async () => {
    render(<PostTab {...tabProps} listIncomplete={false} />);
    const button = (await screen.findByText(csvLabel())) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(downloadCsv).toHaveBeenCalledTimes(1);
  });

  it('shows the translated export message when the server refuses', async () => {
    vi.mocked(downloadCsv).mockRejectedValue(new ApiError(409, 'Export failed (409)', 'EXPORT_NOTHING_COMPUTED'));
    render(<PostTab {...tabProps} />);
    fireEvent.click(await screen.findByText(csvLabel()));
    expect(await screen.findByText(i18n.t('completeness.exportNothingComputed', { ns: 'common' }))).toBeTruthy();
    expect(screen.queryByText('Export failed (409)')).toBeNull();
  });
});

describe('the Alerts tab CSV button', () => {
  it('is disabled while the list is incomplete and enabled once it is complete', async () => {
    const { unmount } = render(<AlertsTab {...tabProps} listIncomplete />);
    expect(((await screen.findByText(csvLabel())) as HTMLButtonElement).disabled).toBe(true);
    unmount();
    render(<AlertsTab {...tabProps} />);
    expect(((await screen.findByText(csvLabel())) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('the Lists table Export item', () => {
  const row = (list_id: string, status: 'COMPLETE' | 'INCOMPLETE') => ({
    list_id, name: `List ${list_id}`, location_count: 2, commodity: null, analyses: ['post2020'],
    last_run: null, created_at: null, status, computed: status === 'COMPLETE' ? 2 : 0, total: 2,
  });

  it('is disabled for an incomplete list and enabled for a complete one', async () => {
    vi.mocked(getLists).mockResolvedValue([row('a', 'INCOMPLETE'), row('b', 'COMPLETE')] as any);
    render(<MemoryRouter><ListsTable /></MemoryRouter>);
    await screen.findByText('List a');
    const exportItem = () => screen.getByRole('menuitem', { name: i18n.t('table.menuExport', { ns: 'lists' }) }) as HTMLButtonElement;

    fireEvent.click(screen.getAllByRole('button', { name: '⋯' })[0]);
    expect(exportItem().disabled).toBe(true);
    expect(exportItem().title).toBe(incompleteHint());
    fireEvent.click(exportItem());
    expect(downloadCsv).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: '⋯' })[1]);
    await waitFor(() => expect(exportItem().disabled).toBe(false));
    fireEvent.click(exportItem());
    expect(downloadCsv).toHaveBeenCalledTimes(1);
  });
});
