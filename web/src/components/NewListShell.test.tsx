// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { getLists, getSizeReadback, getUploadJobStatus, submitUpload } from '../api/endpoints';
import NewListShell from './NewListShell';
import { getPendingUploadJobId, setPendingUploadJobId } from '../lib/uploadSession';
import { uploadFile, renderShell, unitLabelOf } from './NewListShell.testSupport';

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

describe('NewListShell i18n', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('renders create-state upload strings via i18n', () => {
    render(
      <MemoryRouter>
        <NewListShell />
      </MemoryRouter>,
    );

    expect(screen.getByText(i18n.t('upload.createTitle', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.fieldFile', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('upload.chooseFile', { ns: 'lists' }) })).toBeTruthy();
    expect(screen.getByPlaceholderText(i18n.t('upload.fieldListNamePlaceholder', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.backToLists', { ns: 'lists' }))).toBeTruthy();
  });

  it('mounts review sub-state and renders upload.stats.* and upload.table.* strings', async () => {
    vi.mocked(submitUpload).mockResolvedValue({
      job_id: 'job-review',
      list_id: 'list-review',
      state: 'queued',
    });
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'job-review',
      state: 'awaiting_commit',
      records_total: 2,
      records_processed: 2,
      locations_ok: 1,
      locations_error: 1,
      report_ready: true,
      records: [
        { load_order: 0, name: 'Plot A', phase: 'analysis', status: 'ok', error_code: null, explanation: null },
        { load_order: 1, name: 'Plot B', phase: 'parse', status: 'error', error_code: 'GEOMETRY_INVALID', explanation: 'record geometry could not be parsed' },
      ],
      list_id: 'list-review',
      run_id: 'run-review',
      list_status: 'COMPLETE',
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });

    render(
      <MemoryRouter>
        <NewListShell />
      </MemoryRouter>,
    );

    uploadFile();
    fireEvent.click(screen.getByRole('button', { name: /upload & analyze/i }));

    expect(await screen.findByText(i18n.t('upload.reviewTitle', { ns: 'lists' }))).toBeTruthy();
    expect(screen.queryByText(i18n.t('upload.largeLists', { ns: 'lists' }))).toBeNull();

    expect(screen.getByText(i18n.t('upload.stats.locations', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.stats.analysedOk', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.stats.errors', { ns: 'lists' }))).toBeTruthy();

    expect(screen.getByText(i18n.t('table.order', { ns: 'common' }))).toBeTruthy();
    // D10: the header carries the results table's own info chip (its accessible name is the chip's title).
    expect(screen.getByRole('button', { name: i18n.t('info.loadOrderVsId.title', { ns: 'common' }) })).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.table.name', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.table.phase', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.table.status', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.table.explanation', { ns: 'lists' }))).toBeTruthy();
  });

  it('keeps queued progress indeterminate, even when counts are present', async () => {
    vi.mocked(submitUpload).mockResolvedValue({
      job_id: 'job-queued',
      list_id: 'list-queued',
      state: 'queued',
    });
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'job-queued',
      state: 'queued',
      records_total: 5,
      records_processed: 1,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'list-queued',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });

    render(
      <MemoryRouter>
        <NewListShell />
      </MemoryRouter>,
    );

    uploadFile();
    fireEvent.click(screen.getByRole('button', { name: /upload & analyze/i }));

    expect(await screen.findByText(i18n.t('upload.queued', { ns: 'lists' }))).toBeTruthy();
    const progress = screen.getByTestId('upload-progress');
    expect(progress.getAttribute('value')).toBeNull();
    expect(screen.queryByText(i18n.t('upload.plotsAnalysed', { ns: 'lists', done: 1, total: 5 }))).toBeNull();
  });

  it('resumes a persisted in-progress upload job on mount (hard-refresh safety)', async () => {
    setPendingUploadJobId('job-persist');
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'job-persist',
      state: 'analysing',
      records_total: 5,
      records_processed: 2,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'list-persist',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });

    render(
      <MemoryRouter>
        <NewListShell />
      </MemoryRouter>,
    );

    expect(await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByTestId('upload-progress')).toBeTruthy();
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledWith('job-persist');
  });

  it('clears persisted upload job when resumed polling reaches done', async () => {
    setPendingUploadJobId('job-done');
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'job-done',
      state: 'done',
      records_total: 4,
      records_processed: 4,
      locations_ok: 3,
      locations_error: 1,
      report_ready: true,
      records: null,
      list_id: 'list-success',
      run_id: 'run-success',
      list_status: 'COMPLETE',
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-success',
        name: 'List Success',
        location_count: 4,
        commodity: 'Cocoa',
        analyses: [],
        last_run: null,
        created_at: null,
        status: 'COMPLETE',
        computed: null,
        total: null,
      },
    ]);

    render(
      <MemoryRouter>
        <NewListShell />
      </MemoryRouter>,
    );

    expect(await screen.findByText(i18n.t('upload.successTitle', { ns: 'lists' }))).toBeTruthy();
    expect(getPendingUploadJobId()).toBeNull();
  });

  it('mounts success sub-state and renders upload.stats.* strings', async () => {
    vi.mocked(submitUpload).mockResolvedValue({
      job_id: 'job-success',
      list_id: 'list-success',
      state: 'queued',
    });
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'job-success',
      state: 'done',
      records_total: 4,
      records_processed: 4,
      locations_ok: 3,
      locations_error: 1,
      report_ready: true,
      records: null,
      list_id: 'list-success',
      run_id: 'run-success',
      list_status: 'COMPLETE',
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-success',
        name: 'List Success',
        location_count: 4,
        commodity: 'Cocoa',
        analyses: [],
        last_run: null,
        created_at: null,
        status: 'COMPLETE',
        computed: null,
        total: null,
      },
    ]);

    render(
      <MemoryRouter>
        <NewListShell />
      </MemoryRouter>,
    );

    uploadFile();
    fireEvent.click(screen.getByRole('button', { name: /upload & analyze/i }));

    expect(await screen.findByText(i18n.t('upload.successTitle', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.stats.locations', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.stats.analysedOk', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('upload.stats.errors', { ns: 'lists' }))).toBeTruthy();
  });

  it('upload top-level catalog values are byte-identical', () => {
    expect(i18n.t('upload.uploadingTitle', { ns: 'lists' })).toBe('Uploading…');
    expect(i18n.t('upload.analysingTitle', { ns: 'lists' })).toBe('Analyzing upload…');
    expect(i18n.t('upload.largeLists', { ns: 'lists' })).toBe('This may take some time for large lists and locations.');
    expect(i18n.t('upload.queued', { ns: 'lists' })).toBe('Waiting in queue…');
    expect(i18n.t('upload.reviewTitle', { ns: 'lists' })).toBe('Review analyzed records');
    expect(i18n.t('upload.committingTitle', { ns: 'lists' })).toBe('Committing list…');
    expect(i18n.t('upload.createTitle', { ns: 'lists' })).toBe('Create a new list');
    expect(i18n.t('upload.fieldFile', { ns: 'lists' })).toBe('File');
    expect(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' })).toBe('Upload file');
    expect(i18n.t('upload.chooseFile', { ns: 'lists' })).toBe('Choose file');
    expect(i18n.t('upload.fieldListName', { ns: 'lists' })).toBe('List name');
    expect(i18n.t('upload.fieldOptional', { ns: 'lists' })).toBe('(optional)');
    expect(i18n.t('upload.fieldListNamePlaceholder', { ns: 'lists' })).toBe('Defaults to the file name');
    expect(i18n.t('upload.fieldCommodity', { ns: 'lists' })).toBe('Commodity');
    expect(i18n.t('upload.backToLists', { ns: 'lists' })).toBe('← Back to lists');
    expect(i18n.t('upload.successTitle', { ns: 'lists' })).toBe('List created');
    expect(i18n.t('upload.analysisPending', { ns: 'lists' })).toBe('Location analysis pending.');
  });

  it('upload.stats.* category values are byte-identical', () => {
    expect(i18n.t('upload.stats.locations', { ns: 'lists' })).toBe('Locations');
    expect(i18n.t('upload.stats.analysedOk', { ns: 'lists' })).toBe('Analyzed OK');
    expect(i18n.t('upload.stats.errors', { ns: 'lists' })).toBe('Errors');
  });

  it('upload.table.* category values are byte-identical', () => {
    expect(i18n.t('upload.table.loadOrder', { ns: 'lists' })).toBe('Load order');
    expect(i18n.t('upload.table.name', { ns: 'lists' })).toBe('Name');
    expect(i18n.t('upload.table.phase', { ns: 'lists' })).toBe('Phase');
    expect(i18n.t('upload.table.status', { ns: 'lists' })).toBe('Status');
    expect(i18n.t('upload.table.explanation', { ns: 'lists' })).toBe('Explanation');
  });

  it('analysingHint renders byte-identical with a sample fileName', () => {
    const fileName = 'my-plots.zip';
    expect(i18n.t('upload.analysingHint', { ns: 'lists', fileName }))
      .toBe('Analyzing my-plots.zip. This may take some time for large lists and locations.');
  });

  describe('upload i18n keys (EN byte-identity)', () => {
    it('cancel', () => {
      expect(i18n.t('upload.cancel', { ns: 'lists' })).toBe('Cancel');
    });
    it('haltAndCommit uses plain ampersand', () => {
      expect(i18n.t('upload.haltAndCommit', { ns: 'lists' })).toBe('Halt & commit');
    });
    it('commitList', () => {
      expect(i18n.t('upload.commitList', { ns: 'lists' })).toBe('Commit list');
    });
    it('discard', () => {
      expect(i18n.t('upload.discard', { ns: 'lists' })).toBe('Discard');
    });
    it('uploadInstructions', () => {
      expect(i18n.t('upload.uploadInstructions', { ns: 'lists' })).toBe(
        'Upload a CSV, Excel workbook (.xlsx), GeoJSON, KML or zipped shapefile (.zip) of locations. The file is validated and analyzed on upload. Coordinates should be WGS 84 latitude and longitude (EPSG:4326). Files in another recognized coordinate system are converted where possible.',
      );
    });
    it('uploadAndAnalyse uses plain ampersand', () => {
      expect(i18n.t('upload.uploadAndAnalyse', { ns: 'lists' })).toBe('Upload & analyze');
    });
    it('viewList', () => {
      expect(i18n.t('upload.viewList', { ns: 'lists' })).toBe('View list');
    });
  });

  describe('upload i18n keys (MT parity)', () => {
    const KEYS = [
      'upload.cancel',
      'upload.haltAndCommit',
      'upload.commitList',
      'upload.discard',
      'upload.uploadInstructions',
      'upload.uploadAndAnalyse',
      'upload.viewList',
    ] as const;

    it.each(['es', 'pt', 'fr', 'id'])('all keys translated (differ from EN) for %s', (lng) => {
      for (const key of KEYS) {
        expect(i18n.t(key, { ns: 'lists', lng })).not.toBe(
          i18n.t(key, { ns: 'lists', lng: 'en' }),
        );
      }
    });

    it.each([
      ['es', 'Cargue un CSV, un libro de Excel (.xlsx), GeoJSON, KML o un shapefile comprimido (.zip) de ubicaciones.'],
      ['fr', "Téléversez un CSV, un classeur Excel (.xlsx), un GeoJSON, un KML ou un shapefile compressé (.zip) d'emplacements."],
      ['id', 'Unggah CSV, buku kerja Excel (.xlsx), GeoJSON, KML, atau shapefile ZIP (.zip) lokasi.'],
      ['pt', 'Envie um CSV, uma pasta de trabalho do Excel (.xlsx), GeoJSON, KML ou um shapefile compactado (.zip) de locais.'],
    ])('uploadInstructions states CRS expectation in %s', (lng, firstSentence) => {
      const value = i18n.t('upload.uploadInstructions', { ns: 'lists', lng });
      expect(value).toContain('EPSG:4326');
      expect(value).toContain('WGS 84');
      expect(value).not.toBe(i18n.t('upload.uploadInstructions', { ns: 'lists', lng: 'en' }));
      expect(value.startsWith(firstSentence)).toBe(true);
    });
  });

  it('shows the CRS expectation before the file picker with no file chosen', () => {
    const { container } = render(
      <MemoryRouter>
        <NewListShell />
      </MemoryRouter>,
    );

    const note = container.querySelector('.new-list-shell-note');
    const chooseButton = screen.getByRole('button', { name: i18n.t('upload.chooseFile', { ns: 'lists' }) });
    expect(note).not.toBeNull();
    expect(note?.textContent).toContain('EPSG:4326');
    expect((note!.compareDocumentPosition(chooseButton) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    expect(screen.queryByTestId('selected-file-name')).toBeNull();
  });

  // Sizing section
  const openSizeSection = () => {
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.expand', { ns: 'lists' })));
  };

  // The unit is no longer picked from a select: it is determined by the Area/Radius kind, so declaring the
  // kind is what these helpers do. `kind` defaults to 'area' because these assertions were written against hectares.
  const chooseManualSize = (value: string, kind: 'area' | 'radius' = 'area') => {
    openSizeSection();
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceManual', { ns: 'lists' })));
    fireEvent.click(screen.getByTestId(`general-size-kind-${kind}`));
    fireEvent.change(screen.getByLabelText(i18n.t('upload.size.valueLabel', { ns: 'lists' })), {
      target: { value },
    });
  };

  it('readback_is_absent_when_the_api_is_unavailable', async () => {
    // The readback has one owner, GET /api/geometry/size-readback. With that endpoint failing, the UI must
    // show the unavailable state and no number. This fails the moment the frontend re-derives the radius
    // locally, i.e. exactly when a second owner of the formula appears.
    vi.mocked(getSizeReadback).mockRejectedValue(new Error('backend down'));

    renderShell();

    chooseManualSize('3.92');

    await screen.findByTestId('size-readback-unavailable');

    const readback = screen.getByTestId('size-readback');
    expect(screen.queryByTestId('size-readback-radius')).toBeNull();
    // 111.7 m is the value a local re-derivation of 3.92 ha would produce. No digit of any derived number may
    // appear when the one owner is unreachable.
    expect(/\d/.test(readback.textContent ?? '')).toBe(false);
  });

  it('renders the served readback verbatim, computing nothing locally', async () => {
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7,
      area_ha: 3.92,
      ring_inner_m: 111.7,
      ring_outer_m: 611.7,
      ring_area_ha: 108.79,
    });

    renderShell();

    chooseManualSize('3.92');

    const radius = await screen.findByTestId('size-readback-radius');
    expect(radius.textContent).toContain('111.7');
    expect(screen.getByText(i18n.t('upload.size.ringExcludesAoi', { ns: 'lists' }))).toBeTruthy();
  });

  it('blocks submit until a unit is chosen — the unit is never defaulted', () => {
    renderShell();

    uploadFile();
    const submit = screen.getByRole('button', {
      name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }),
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);

    // The same guarantee restated: the unit is never defaulted, but what the user must declare is the kind;
    // until they do, the value input is disabled and submit is blocked with an inline reason rather than
    // silently assuming hectares.
    openSizeSection();
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceManual', { ns: 'lists' })));
    expect((screen.getByTestId('general-size-kind-area') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId('general-size-kind-radius') as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByTestId('general-size-unit')).toBeNull();
    expect(screen.getByTestId('size-blocked-reason').textContent).toBe(
      i18n.t('upload.size.kindRequired', { ns: 'lists' }),
    );
    expect(submit.disabled).toBe(true);

    fireEvent.click(screen.getByTestId('general-size-kind-area'));
    fireEvent.change(screen.getByLabelText(i18n.t('upload.size.valueLabel', { ns: 'lists' })), {
      target: { value: '3.92' },
    });
    expect(unitLabelOf('general-size-unit')).toBe('ha');
    expect(screen.queryByTestId('size-blocked-reason')).toBeNull();
    expect(submit.disabled).toBe(false);
  });

  it('passes the sizing spec through to submitUpload', async () => {
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: null, ring_outer_m: null, ring_area_ha: null,
    });
    vi.mocked(submitUpload).mockResolvedValue({
      job_id: 'job-size', list_id: 'list-size', state: 'queued',
    });
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'job-size', state: 'analysing', records_total: 0, records_processed: 0,
      locations_ok: null, locations_error: null, report_ready: false, records: null,
      list_id: 'list-size', run_id: null, list_status: null, computed: null, total: null,
    } as never);

    renderShell();

    uploadFile();
    chooseManualSize('3.92');
    fireEvent.click(screen.getByRole('button', {
      name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }),
    }));

    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalled());
    const sizing = vi.mocked(submitUpload).mock.calls[0][3];
    expect(sizing).toMatchObject({ size_source: 'manual', size_value: '3.92', size_unit: 'ha' });
  });

  it('renders localized upload CTA in DOM via es i18n provider instance', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    render(
      <I18nextProvider i18n={esI18n}>
        <MemoryRouter>
          <NewListShell />
        </MemoryRouter>
      </I18nextProvider>,
    );

    expect(
      screen.getByRole('button', {
        name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists', lng: 'es' }),
      }),
    ).toBeTruthy();
  });
});

describe('i18n catalog', () => {
  it('every new key resolves in EN', () => {
    const keys = [
      'upload.fieldMap.title', 'upload.fieldMap.summary', 'upload.fieldMap.instructions',
      'upload.fieldMap.change', 'upload.fieldMap.colTarget', 'upload.fieldMap.colColumn',
      'upload.fieldMap.colSamples', 'upload.fieldMap.colMethod', 'upload.fieldMap.notMapped',
      'upload.fieldMap.geometryRequired',
      'upload.fieldMap.target.latitude', 'upload.fieldMap.target.longitude',
      'upload.fieldMap.target.geometry', 'upload.fieldMap.target.location_name',
      'upload.fieldMap.method.exact', 'upload.fieldMap.method.normalized',
      'upload.fieldMap.method.synonym', 'upload.fieldMap.method.override',
      'upload.fieldMap.method.none',
      'upload.chooseFile',
      'upload.size.legend', 'upload.size.required', 'upload.size.area', 'upload.size.radius',
      'upload.size.valueAriaLabel', 'upload.size.unitAriaLabel', 'upload.size.unitPlaceholder',
      'upload.size.unitRequired',
      'upload.size.kindLegend', 'upload.size.kindRequired', 'upload.size.unitsUnavailable',
      'upload.size.valueMustBePositive', 'upload.size.valueBelowMinimum',
      'upload.size.unit.ha', 'upload.size.unit.m2', 'upload.size.unit.km', 'upload.size.unit.m',
    ];
    for (const key of keys) {
      const value = i18n.t(key, { ns: 'lists' });
      expect(value).not.toBe(key);
      expect(value.length).toBeGreaterThan(0);
    }
  });

  it('buffer metre unit is localized in every locale and retired legacy keys stay absent', () => {
    const retired = ['unitM', 'unitHa', 'unitKm', 'bufferUnitRequired'];
    for (const lng of ['en', 'es', 'pt', 'fr', 'id']) {
      const size = (i18n.getResourceBundle(lng, 'lists') as any)?.upload?.size ?? {};
      for (const key of retired) {
        expect(Object.keys(size)).not.toContain(key);
      }
      expect(size.unit?.ha).toBeTruthy();
      expect(size.unit?.km).toBeTruthy();
      expect(size.unit?.m).toBeTruthy();
    }
  });
  it.each(['es', 'pt', 'fr', 'id'])('mapping-step copy is translated for %s', (lng) => {
    const keys = [
      'upload.fieldMap.title', 'upload.fieldMap.change', 'upload.fieldMap.geometryRequired',
      'upload.chooseFile',
      'upload.fieldMap.method.synonym', 'upload.fieldMap.target.latitude',
      'upload.size.legend', 'upload.size.unitRequired', 'upload.size.unitPlaceholder',
    ];
    for (const key of keys) {
      expect(i18n.t(key, { ns: 'lists', lng })).not.toBe(i18n.t(key, { ns: 'lists', lng: 'en' }));
    }
  });
});
