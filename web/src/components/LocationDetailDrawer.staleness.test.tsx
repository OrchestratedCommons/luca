// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import LocationDetailDrawer from './LocationDetailDrawer';
import { getLocationDetail, updateLocation } from '../api/endpoints';
import type { LocationDetail } from '../types/results';
import * as scopedCommit from '../lib/scopedCommit';

vi.mock('../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const makeDetail = (
  locationId: number,
  name: string,
  overrides: Partial<LocationDetail> = {},
): LocationDetail => ({
  location_id: locationId,
  name,
  annotation: null,
  centroid_lat: null,
  centroid_lon: null,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  total_area_ha: 100,
  loss_by_year_sbtn: { 2021: 1 },
  loss_by_year_jrc: { 2021: 2 },
  drivers: {},
  alert_area_ha: 12,
  sbtn_alert_area_ha: 8,
  jrc_alert_area_ha: 4,
  window_start: '2025-01-01',
  window_end: '2025-12-31',
  dominant_driver: 'None detected',
  is_tie: false,
  ...overrides,
});

describe('LocationDetailDrawer staleness seam', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects stale save commit after navigating to a different location', async () => {
    const saveDeferred = deferred<LocationDetail>();

    vi.mocked(getLocationDetail)
      .mockResolvedValueOnce(makeDetail(10, 'Loc A'))
      .mockResolvedValueOnce(makeDetail(11, 'Loc B'));
    vi.mocked(updateLocation).mockReturnValueOnce(saveDeferred.promise as never);

    const { rerender } = render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />,
    );

    await screen.findByRole('heading', { name: 'Loc A' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Edited A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    rerender(<LocationDetailDrawer listId="list-1" locationId={11} isOpen={true} onClose={() => {}} />);

    await screen.findByRole('heading', { name: 'Loc B' });
    saveDeferred.resolve(makeDetail(10, 'STALE-A', { annotation: 'late' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Loc B' })).toBeTruthy();
    });
    expect(screen.queryByText('STALE-A')).toBeNull();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Loc B');
  });

  it('stale save is rejected even when merge guard would admit it (A → B → A)', async () => {
    const saveDeferred = deferred<LocationDetail>();

    vi.mocked(getLocationDetail)
      .mockResolvedValueOnce(makeDetail(10, 'Loc A'))
      .mockResolvedValueOnce(makeDetail(11, 'Loc B'))
      .mockResolvedValueOnce(makeDetail(10, 'FRESH-A'));
    vi.mocked(updateLocation).mockReturnValueOnce(saveDeferred.promise as never);

    const { rerender } = render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />,
    );

    await screen.findByRole('heading', { name: 'Loc A' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Edited A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    rerender(<LocationDetailDrawer listId="list-1" locationId={11} isOpen={true} onClose={() => {}} />);
    await screen.findByRole('heading', { name: 'Loc B' });

    rerender(<LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />);
    await screen.findByRole('heading', { name: 'FRESH-A' });

    saveDeferred.resolve(makeDetail(10, 'STALE-SAVE', { annotation: 'late stale save' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'FRESH-A' })).toBeTruthy();
    });
    expect(screen.queryByText('STALE-SAVE')).toBeNull();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('FRESH-A');
  });

  it('stale fetch is rejected for overlapping fetches on the same locationId', async () => {
    const first = deferred<LocationDetail>();
    const second = deferred<LocationDetail>();

    vi.mocked(getLocationDetail)
      .mockReturnValueOnce(first.promise as never)
      .mockReturnValueOnce(second.promise as never);

    const { rerender } = render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />,
    );

    rerender(<LocationDetailDrawer listId="list-2" locationId={10} isOpen={true} onClose={() => {}} />);

    second.resolve(makeDetail(10, 'CURRENT-SECOND'));
    await screen.findByRole('heading', { name: 'CURRENT-SECOND' });

    first.resolve(makeDetail(10, 'STALE-FIRST'));

    await waitFor(() => {
      expect(vi.mocked(getLocationDetail)).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('heading', { name: 'CURRENT-SECOND' })).toBeTruthy();
    });
    expect(screen.queryByText('STALE-FIRST')).toBeNull();
  });

  it('save merges editable fields only and preserves fetched metric/wire-state fields', async () => {
    vi.mocked(getLocationDetail).mockResolvedValueOnce(
      makeDetail(10, 'Loc A', {
        total_area_ha: 100,
        alerts_wire_state: 'Complete',
      }),
    );
    vi.mocked(updateLocation).mockResolvedValueOnce(
      makeDetail(10, 'Renamed', {
        annotation: 'New annotation',
        total_area_ha: 999,
        alerts_wire_state: 'Failed',
      }),
    );

    render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} analyses={['alerts']} />,
    );

    await screen.findByRole('heading', { name: 'Loc A' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'New annotation' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByRole('heading', { name: 'Renamed' });
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Renamed');
    expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('New annotation');
    expect(screen.getByText((text) => text.includes('100.00 ha'))).toBeTruthy();
    expect(screen.queryByText((text) => text.includes('999.00 ha'))).toBeNull();
    expect(screen.queryByText('Failed')).toBeNull();
  });

  it('gate lifecycle: rerunning fetch effect does not poison liveness', async () => {
    vi.mocked(getLocationDetail)
      .mockResolvedValueOnce(makeDetail(10, 'A-1'))
      .mockResolvedValueOnce(makeDetail(11, 'B-1'))
      .mockResolvedValueOnce(makeDetail(10, 'A-2'));

    const { rerender } = render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />,
    );

    await screen.findByRole('heading', { name: 'A-1' });
    rerender(<LocationDetailDrawer listId="list-1" locationId={11} isOpen={true} onClose={() => {}} />);
    await screen.findByRole('heading', { name: 'B-1' });
    rerender(<LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />);

    await screen.findByRole('heading', { name: 'A-2' });
  });

  it('unmount drop: in-flight fetch resolves to dropped commits (commitIfCurrent returns false)', async () => {
    const fetchDeferred = deferred<LocationDetail>();
    vi.mocked(getLocationDetail).mockReturnValueOnce(fetchDeferred.promise as never);
    const commitSpy = vi.spyOn(scopedCommit, 'commitIfCurrent');

    const { unmount } = render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />,
    );

    unmount();
    fetchDeferred.resolve(makeDetail(10, 'After unmount'));

    await waitFor(() => {
      expect(commitSpy).toHaveBeenCalled();
      expect(
        commitSpy.mock.results.some((result) => result.type === 'return' && result.value === false),
      ).toBe(true);
    });
  });

  it('no-op save keeps draft values when server returns unchanged editable fields', async () => {
    vi.mocked(getLocationDetail).mockResolvedValueOnce(
      makeDetail(10, 'Original', {
        annotation: 'Original note',
      }),
    );
    vi.mocked(updateLocation).mockResolvedValueOnce(
      makeDetail(10, 'Original', {
        annotation: 'Original note',
      }),
    );

    render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />,
    );

    await screen.findByRole('heading', { name: 'Original' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Client Draft Name' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Client Draft Note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(vi.mocked(updateLocation)).toHaveBeenCalledTimes(1);
    });

    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Client Draft Name');
    expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('Client Draft Note');
  });

  it('happy path save still updates heading and input', async () => {
    vi.mocked(getLocationDetail).mockResolvedValueOnce(makeDetail(10, 'Old Name'));
    vi.mocked(updateLocation).mockResolvedValueOnce(
      makeDetail(10, 'New Name', {
        annotation: 'Saved note',
      }),
    );

    render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />,
    );

    await screen.findByRole('heading', { name: 'Old Name' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New Name' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Saved note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByRole('heading', { name: 'New Name' });
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('New Name');
  });
});
