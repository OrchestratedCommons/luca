// SPDX-License-Identifier: Apache-2.0

// Manual single-location block. These drive the real NewListShell through the existing harness
// and assert the emitted GeoJSON/File that reaches submitUpload, so the "one pipeline"
// property is verified rather than assumed.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';

vi.mock('../api/endpoints', () => ({
  getDatasetProfiles: vi.fn(() => Promise.resolve(null)),
  getUploadReadiness: vi.fn(() => Promise.resolve({ ready: true, code: null, dataset: null })),
  commitUpload: vi.fn(),
  discardUpload: vi.fn(),
  getLists: vi.fn(),
  getSizeReadback: vi.fn(),
  getUploadJobStatus: vi.fn(),
  haltUpload: vi.fn(),
  inspectUpload: vi.fn(),
  isUploadError: (value: unknown) => (
    typeof value === 'object' && value !== null && 'status' in value && 'code' in value && 'message' in value
  ),
  submitUpload: vi.fn(),
}));

import { getSizeReadback, getUploadJobStatus, submitUpload } from '../api/endpoints';
import NewListShell from './NewListShell';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta } from '../types/results';

const C4_UNITS = { area: ['ha'], radius: ['km'], buffer: ['m'] };

const metaWith = (units: Record<string, string[]>): AppMeta => ({
  loss_years: [2024, 2025],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.01,
  mixed_threshold: 0.5,
  show_eudr_badge: false,
  units,
});

const shellTree = () => (
  <MetaValueProvider value={metaWith(C4_UNITS)}>
    <MemoryRouter>
      <NewListShell />
    </MemoryRouter>
  </MetaValueProvider>
);

const renderShell = () => render(shellTree());

const analysingJob = (id: string) => ({
  job_id: id,
  state: 'analysing' as const,
  records_total: 0,
  records_processed: 0,
  locations_ok: null,
  locations_error: null,
  report_ready: false,
  records: null,
  list_id: `list-${id}`,
  run_id: null,
  list_status: null,
  computed: null,
  total: null,
  code: null,
  message: null,
  detail: null,
});

const openManualBlock = () => {
  fireEvent.click(screen.getByTestId('add-mode-manual'));
};

/** Read a File's text in jsdom (Blob.text() is not available in the test env). */
const readFileText = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsText(file);
});

/** Assert the synthesized `.geojson` File produced by a manual submit and return its parsed FC. */
const submittedGeoJson = async () => {
  await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalled());
  const file = vi.mocked(submitUpload).mock.calls[0][0] as File;
  expect(file.name.endsWith('.geojson')).toBe(true);
  return JSON.parse(await readFileText(file)) as {
    type: string;
    features: { properties: { name: string }; geometry: { type: string; coordinates: unknown } }[];
  };
};

describe('the two creation blocks', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: null, ring_outer_m: null, ring_area_ha: null,
    });
  });

  it('presents two option blocks, manual FIRST in DOM order, upload second', () => {
    renderShell();
    const select = screen.getByTestId('add-mode-select');
    const radios = Array.from(select.querySelectorAll('input[type="radio"]'))
      .map((r) => (r as HTMLInputElement).getAttribute('value'));
    expect(radios).toEqual(['manual', 'upload']);
  });

  it('upload block is the default-active (existing behaviour unchanged); manual is choosable', () => {
    renderShell();
    // Default state: the incumbent upload flow is what renders.
    expect(screen.getByTestId('upload-block')).toBeTruthy();
    expect(screen.queryByTestId('manual-block')).toBeNull();

    openManualBlock();
    expect(screen.getByTestId('manual-block')).toBeTruthy();
    expect(screen.queryByTestId('upload-block')).toBeNull();
  });

  it('exactly one block is live at a time; the other is not rendered/submitted', async () => {
    renderShell();
    openManualBlock();
    expect(screen.queryByTestId('upload-block')).toBeNull();

    fireEvent.click(screen.getByTestId('manual-geometry-point'));
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'X' } });
    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('manual-lon'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('manual-size-kind-area'));
    fireEvent.change(screen.getByTestId('manual-size-value'), { target: { value: '5' } });

    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) }));
    const fc = await submittedGeoJson();
    // no user-chosen file is ever carried by the manual submission
    expect(fc.features).toHaveLength(1);
  });
});

describe('manual point mode', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: null, ring_outer_m: null, ring_area_ha: null,
    });
    vi.mocked(getUploadJobStatus).mockResolvedValue(analysingJob('j') as never);
    vi.mocked(submitUpload).mockResolvedValue({ job_id: 'j', list_id: 'list-j', state: 'queued' } as never);
  });

  it('submit is blocked without a name, with a stated reason', () => {
    renderShell();
    openManualBlock();
    const submit = screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) });
    expect(submit.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('manual-blocked-reason').textContent)
      .toBe(i18n.t('upload.manual.nameRequired', { ns: 'lists' }));
  });

  it('name lands on BOTH the List (list_name) and the Location (feature name); order inverted once', async () => {
    renderShell();
    openManualBlock();
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'Acme Plot' } });
    fireEvent.click(screen.getByTestId('manual-geometry-point'));
    // lat=1, lon=2 -> GeoJSON coordinates must be [2, 1]
    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('manual-lon'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('manual-size-kind-area'));
    fireEvent.change(screen.getByTestId('manual-size-value'), { target: { value: '5' } });

    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) }));
    const fc = await submittedGeoJson();
    expect(fc.features[0].properties.name).toBe('Acme Plot');           // the Location's name
    const [, listNameArg] = vi.mocked(submitUpload).mock.calls[0];
    expect(listNameArg).toBe('Acme Plot');                              // the List's name
    expect(fc.features[0].geometry).toEqual({ type: 'Point', coordinates: [2, 1] });
  });

  it('point mode submits the manual SizingSpec (published unit, never FE-supplied)', async () => {
    renderShell();
    openManualBlock();
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'P' } });
    fireEvent.click(screen.getByTestId('manual-geometry-point'));
    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('manual-lon'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('manual-size-kind-radius'));
    fireEvent.change(screen.getByTestId('manual-size-value'), { target: { value: '0.5' } });
    expect(screen.getByTestId('manual-size-unit').getAttribute('data-unit')).toBe('km');

    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) }));
    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalled());
    const sizing = vi.mocked(submitUpload).mock.calls[0][3];
    // arg 3 is the SizingSpec slot, the same object the upload path submits
    expect(sizing).toMatchObject({ size_source: 'manual', size_value: '0.5', size_unit: 'km' });
  });

  it('point mode refuses an out-of-range latitude (a transposed pair is caught by range)', () => {
    renderShell();
    openManualBlock();
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'N' } });
    fireEvent.click(screen.getByTestId('manual-geometry-point'));
    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '120' } });
    fireEvent.change(screen.getByTestId('manual-lon'), { target: { value: '45' } });
    const submit = screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) });
    expect(submit.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('manual-blocked-reason').textContent)
      .toBe(i18n.t('upload.manual.coordsOutOfRange', { ns: 'lists' }));
  });

  it('point mode requires a size — kind missing is a stated reason', () => {
    renderShell();
    openManualBlock();
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'P' } });
    fireEvent.click(screen.getByTestId('manual-geometry-point'));
    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('manual-lon'), { target: { value: '20' } });
    const submit = screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) });
    expect(submit.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('manual-blocked-reason').textContent)
      .toBe(i18n.t('upload.size.kindRequired', { ns: 'lists' }));
  });
});

describe('manual polygon mode', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: null, ring_outer_m: null, ring_area_ha: null,
    });
    vi.mocked(getUploadJobStatus).mockResolvedValue(analysingJob('pg') as never);
    vi.mocked(submitUpload).mockResolvedValue({ job_id: 'pg', list_id: 'list-pg', state: 'queued' } as never);
  });

  it('2 pairs is refused with a stated reason; 3 pairs unblocks submit', () => {
    renderShell();
    openManualBlock();
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'Boundary' } });
    fireEvent.click(screen.getByTestId('manual-geometry-polygon'));

    const submit = screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) });
    // all empty -> floor not met
    expect(submit.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('manual-blocked-reason').textContent)
      .toBe(i18n.t('upload.manual.polygonMinPairs', { ns: 'lists' }));

    // fill exactly TWO pairs -> still refused
    fireEvent.change(screen.getByTestId('manual-pair-0-lat'), { target: { value: '0' } });
    fireEvent.change(screen.getByTestId('manual-pair-0-lon'), { target: { value: '0' } });
    fireEvent.change(screen.getByTestId('manual-pair-1-lat'), { target: { value: '0' } });
    fireEvent.change(screen.getByTestId('manual-pair-1-lon'), { target: { value: '10' } });
    expect(submit.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('manual-blocked-reason').textContent)
      .toBe(i18n.t('upload.manual.polygonMinPairs', { ns: 'lists' }));

    // third pair -> submit opens
    fireEvent.change(screen.getByTestId('manual-pair-2-lat'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('manual-pair-2-lon'), { target: { value: '10' } });
    expect(submit.hasAttribute('disabled')).toBe(false);
    expect(screen.queryByTestId('manual-blocked-reason')).toBeNull();
  });

  it('3 pairs submit a CLOSED ring of lon,lat, with the name, no 4th entry needed', async () => {
    renderShell();
    openManualBlock();
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'Tri' } });
    fireEvent.click(screen.getByTestId('manual-geometry-polygon'));

    const pairs: Array<[number, number]> = [[0, 0], [10, 0], [10, 10]];
    for (let i = 0; i < pairs.length; i++) {
      const [lon, lat] = pairs[i];
      // the fields are labelled LAT then LON; the emitted ring is [lon, lat]
      fireEvent.change(screen.getByTestId(`manual-pair-${i}-lat`), { target: { value: String(lat) } });
      fireEvent.change(screen.getByTestId(`manual-pair-${i}-lon`), { target: { value: String(lon) } });
    }

    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) }));
    const fc = await submittedGeoJson();
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].properties.name).toBe('Tri');
    expect(fc.features[0].geometry).toEqual({
      type: 'Polygon',
      // [[lon,lat], ...] with the first pair repeated to close the ring — user never entered it
      coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]]],
    });
  });

  it('polygon mode refuses any pair out of WGS84 range', () => {
    renderShell();
    openManualBlock();
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'N' } });
    fireEvent.click(screen.getByTestId('manual-geometry-polygon'));
    fireEvent.change(screen.getByTestId('manual-pair-0-lat'), { target: { value: '120' } });
    fireEvent.change(screen.getByTestId('manual-pair-0-lon'), { target: { value: '0' } });
    const submit = screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) });
    expect(submit.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('manual-blocked-reason').textContent)
      .toBe(i18n.t('upload.manual.coordsOutOfRange', { ns: 'lists' }));
  });

  it('add-point grows the editor; remove is disabled at the 3-pair floor', () => {
    renderShell();
    openManualBlock();
    fireEvent.click(screen.getByTestId('manual-geometry-polygon'));
    expect(screen.queryByTestId('manual-pair-2')).toBeTruthy();
    // remove disabled at the floor
    expect((screen.getByTestId('manual-pair-0-remove') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('manual-add-point'));
    expect(screen.getByTestId('manual-pair-3')).toBeTruthy();
    expect((screen.getByTestId('manual-pair-0-remove') as HTMLButtonElement).disabled).toBe(false);
  });

  it('negative control: a junk extra row is REFUSED even after 3 valid pairs exist', async () => {
    // Counting only the valid pairs is not enough: a junk 4th row must not ride into the geometry (as
    // null coordinates, via the toCoord non-null assertion) and ship plausibly-wrong location data.
    // It must be blocked with a visible reason and never reach submitUpload.
    renderShell();
    openManualBlock();
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'Boundary' } });
    fireEvent.click(screen.getByTestId('manual-geometry-polygon'));
    // three valid pairs
    fireEvent.change(screen.getByTestId('manual-pair-0-lat'), { target: { value: '0' } });
    fireEvent.change(screen.getByTestId('manual-pair-0-lon'), { target: { value: '0' } });
    fireEvent.change(screen.getByTestId('manual-pair-1-lat'), { target: { value: '0' } });
    fireEvent.change(screen.getByTestId('manual-pair-1-lon'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('manual-pair-2-lat'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('manual-pair-2-lon'), { target: { value: '10' } });
    // add a 4th junk row and fill it with a non-numeric latitude
    fireEvent.click(screen.getByTestId('manual-add-point'));
    fireEvent.change(screen.getByTestId('manual-pair-3-lat'), { target: { value: 'bogus' } });

    const submit = screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) });
    expect(submit.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('manual-blocked-reason').textContent)
      .toBe(i18n.t('upload.manual.polygonRowInvalid', { ns: 'lists' }));
    fireEvent.click(submit);
    expect(vi.mocked(submitUpload)).not.toHaveBeenCalled();
  });
});

describe('XOR by construction', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: null, ring_outer_m: null, ring_area_ha: null,
    });
  });

  it('switching geometry mode clears the other mode values', () => {
    renderShell();
    openManualBlock();

    // enter point values (incl. size)
    fireEvent.click(screen.getByTestId('manual-geometry-point'));
    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('manual-lon'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('manual-size-kind-area'));
    fireEvent.change(screen.getByTestId('manual-size-value'), { target: { value: '5' } });

    // switch to polygon: point values and sizing are cleared
    fireEvent.click(screen.getByTestId('manual-geometry-polygon'));
    expect(screen.queryByTestId('manual-lat')).toBeNull();
    expect(screen.queryByTestId('manual-size-value')).toBeNull();
    expect(screen.queryByTestId('size-readback')).toBeNull();
    // polygon starts at 3 EMPTY pairs
    expect((screen.getByTestId('manual-pair-0-lat') as HTMLInputElement).value).toBe('');

    // fill polygon pairs then switch back to point: pairs cleared, sizing still empty (XOR)
    fireEvent.change(screen.getByTestId('manual-pair-0-lat'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('manual-geometry-point'));
    expect(screen.queryByTestId('manual-pair-0')).toBeNull();
    expect((screen.getByTestId('manual-lat') as HTMLInputElement).value).toBe('');
    // point mode renders the size step again, but the polygon switch cleared its kind+value
    expect((screen.getByTestId('manual-size-kind-area') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId('manual-size-value') as HTMLInputElement).value).toBe('');
  });

  it('switching creation blocks clears the entering block fields', () => {
    renderShell();
    openManualBlock();
    fireEvent.click(screen.getByTestId('manual-geometry-point'));
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'Draft' } });
    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('manual-lon'), { target: { value: '2' } });

    // back to upload block: manual state is cleared
    fireEvent.click(screen.getByTestId('add-mode-upload'));
    expect(screen.queryByTestId('manual-block')).toBeNull();
    expect(screen.getByTestId('upload-block')).toBeTruthy();
  });
});

describe('manual submit re-entrancy', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: null, ring_outer_m: null, ring_area_ha: null,
    });
  });

  const fillValidPoint = () => {
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'Re' } });
    fireEvent.click(screen.getByTestId('manual-geometry-point'));
    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('manual-lon'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('manual-size-kind-area'));
    fireEvent.change(screen.getByTestId('manual-size-value'), { target: { value: '5' } });
  };

  it('double-submit guard: a rapid second fire still yields exactly ONE submitUpload', async () => {
    vi.mocked(getUploadJobStatus).mockResolvedValue(analysingJob('db') as never);
    let resolveUpload: (v: { job_id: string; list_id: string; state: string }) => void;
    vi.mocked(submitUpload).mockImplementation(
      () => new Promise((resolve) => {
        resolveUpload = resolve as (v: { job_id: string; list_id: string; state: string }) => void;
      }),
    );

    renderShell();
    openManualBlock();
    fillValidPoint();
    const submit = screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) });

    fireEvent.click(submit);
    fireEvent.click(submit); // rapid second fire while the first is in flight

    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalled());
    expect(vi.mocked(submitUpload).mock.calls.length).toBe(1);
    // let the pending request finish so the test does not leak a hanging promise
    resolveUpload!({ job_id: 'db', list_id: 'list-db', state: 'queued' });
  });

  it('stale-ref guard: a failed attempt RELEASES the lock so a retry can submit', async () => {
    vi.mocked(getUploadJobStatus).mockResolvedValue(analysingJob('rel') as never);
    vi.mocked(submitUpload).mockRejectedValueOnce(new Error('boom'));

    renderShell();
    openManualBlock();
    fillValidPoint();
    const submit = screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) });

    fireEvent.click(submit);
    // first attempt fails; the outer finally must release the submitting lock
    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(1));

    // wait for the idle form to return (the error render) — only then is the lock releasable
    const retryButton = await screen.findByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) });
    // a retry now succeeds (the lock was not left stale/true)
    vi.mocked(submitUpload).mockResolvedValue({ job_id: 'rel', list_id: 'list-rel', state: 'queued' } as never);
    fireEvent.click(retryButton);
    await vi.waitFor(() => expect(vi.mocked(submitUpload).mock.calls.length).toBe(2));
  });

  it('negative control: a failed manual submission surfaces a VISIBLE manual error, never silent', async () => {
    // A manual submitUpload failure sets the global uploadError/status, but the only error view
    // lives inside the upload block, so in manual mode the failure must not be silent. The flow
    // routes manual failures through the manual block's own visible `manual-error` surface.
    vi.mocked(getUploadJobStatus).mockResolvedValue(analysingJob('fail') as never);
    vi.mocked(submitUpload).mockRejectedValueOnce(new Error('boom'));

    renderShell();
    openManualBlock();
    fillValidPoint();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) }));

    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalled());
    const err = await screen.findByTestId('manual-error');
    expect(err.textContent).toBe(i18n.t('upload.manual.submitFailed', { ns: 'lists' }));
  });

  it('negative control: a manual refusal does NOT persist stale across a mode switch or a field edit', async () => {
    // Refusals/errors are bound to the manual block's lifecycle, so a stale refusal cannot linger
    // across mode switches. The flow clears `manual-error` on both an input edit and a mode switch.
    vi.mocked(getUploadJobStatus).mockResolvedValue(analysingJob('stale') as never);
    vi.mocked(submitUpload).mockRejectedValueOnce(new Error('boom'));

    renderShell();
    openManualBlock();
    fillValidPoint();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) }));
    await screen.findByTestId('manual-error');

    // editing an input clears the stale refusal
    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '3' } });
    await vi.waitFor(() => expect(screen.queryByTestId('manual-error')).toBeNull());

    // recreate a refusal, then a mode switch clears it (both directions)
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.manual.submit', { ns: 'lists' }) }));
    await screen.findByTestId('manual-error');
    fireEvent.click(screen.getByTestId('add-mode-upload'));
    expect(screen.queryByTestId('manual-error')).toBeNull();
    fireEvent.click(screen.getByTestId('add-mode-manual'));
    expect(screen.queryByTestId('manual-error')).toBeNull();
  });
});

describe('manual mode i18n', () => {
  const MANUAL_KEYS = [
    'upload.manual.addMethodLegend', 'upload.manual.blockTitle', 'upload.manual.uploadBlockTitle',
    'upload.manual.nameLabel', 'upload.manual.nameRequired', 'upload.manual.geometryModeLegend',
    'upload.manual.geometryPoint', 'upload.manual.geometryPolygon', 'upload.manual.geometryRequired',
    'upload.manual.pointTitle', 'upload.manual.latLabel', 'upload.manual.lonLabel',
    'upload.manual.latAriaLabel', 'upload.manual.lonAriaLabel', 'upload.manual.pointRequired',
    'upload.manual.coordsOutOfRange', 'upload.manual.sizeRequired', 'upload.manual.polygonTitle',
    'upload.manual.polygonHelp', 'upload.manual.pairLatLabel', 'upload.manual.pairLonLabel',
    'upload.manual.polygonMinPairs', 'upload.manual.addPoint', 'upload.manual.removePoint',
    'upload.manual.polygonRowInvalid', 'upload.manual.buildRefused', 'upload.manual.submitFailed',
    'upload.manual.submit',
  ];

  it('every new key resolves to non-key, non-empty copy in all five locales', () => {
    for (const lng of ['en', 'es', 'pt', 'fr', 'id']) {
      for (const key of MANUAL_KEYS) {
        const value = i18n.t(key, { ns: 'lists', lng });
        expect(value, `${key} in ${lng}`).not.toBe(key);
        expect(value.length).toBeGreaterThan(0);
      }
    }
  });

  it('the block titles and geometry labels are localized (differ from EN) in every target locale', () => {
    const keys = [
      'upload.manual.blockTitle', 'upload.manual.uploadBlockTitle',
      'upload.manual.geometryPoint', 'upload.manual.geometryPolygon', 'upload.manual.submit',
    ];
    for (const lng of ['es', 'pt', 'fr', 'id']) {
      for (const key of keys) {
        expect(i18n.t(key, { ns: 'lists', lng })).not.toBe(i18n.t(key, { ns: 'lists', lng: 'en' }));
      }
    }
  });
});
