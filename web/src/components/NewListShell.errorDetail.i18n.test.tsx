// SPDX-License-Identifier: Apache-2.0

/**
 * The FE-AUTHORED upload-error detail is externalized and translated;
 * SERVER-supplied detail stays verbatim.
 *
 * `ApiError` carries only `status` and `message`; there is no provenance
 * property. Provenance is therefore decided STATICALLY, by which
 * `setUploadError({...})` literal produced the value. So `code === 'HTTP_404'`
 * is NOT a provenance test: both an FE-authored and a server-supplied path can
 * mint HTTP_4xx codes.
 *
 * The first three tests drive the three FE-authored construction sites (English
 * must not render under `fr`).
 * The fourth is the provenance control: it drives the `applyError` ApiError branch,
 * where the message IS the server's, so a blanket "localize every message"
 * implementation passes the first three and FAILS here.
 *
 * All four read `.new-list-error-raw` inside [data-testid="upload-error-technical"]
 * and assert the sibling `.new-list-error-code` separately, so an error-code
 * regression also trips.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { ApiError } from '../api/client';

vi.mock('../api/endpoints', () => ({
  getDatasetProfiles: vi.fn(() => Promise.resolve(null)),
  getUploadReadiness: vi.fn(() => Promise.resolve({ ready: true, code: null, dataset: null })),
  commitUpload: vi.fn(),
  discardUpload: vi.fn(),
  getLists: vi.fn(),
  getUploadJobStatus: vi.fn(),
  haltUpload: vi.fn(),
  isUploadError: (value: unknown) => (
    typeof value === 'object' && value !== null && 'status' in value && 'code' in value && 'message' in value
  ),
  submitUpload: vi.fn(),
}));

import { commitUpload, getLists, getUploadJobStatus, submitUpload } from '../api/endpoints';
import NewListShell from './NewListShell';

const JOB_ID = 'job-err';
const LIST_ID = 'list-err';

const statusPayload = (over: Record<string, unknown>) => ({
  job_id: JOB_ID,
  state: 'done',
  records_total: 1,
  records_processed: 1,
  locations_ok: 1,
  locations_error: 0,
  report_ready: true,
  records: [],
  list_id: LIST_ID,
  run_id: 'run-err',
  list_status: 'COMPLETE',
  computed: null,
  total: null,
  code: null,
  message: null,
  detail: null,
  ...over,
});

function renderShell(lng: string) {
  const localeI18n = i18n.cloneInstance({ lng });
  const { container } = render(
    <I18nextProvider i18n={localeI18n}>
      <MemoryRouter>
        <NewListShell />
      </MemoryRouter>
    </I18nextProvider>,
  );
  return { localeI18n, container };
}

/** Attach a file and submit. Looks the chrome up in the RENDERED locale. */
function startUpload(container: HTMLElement, lng: string) {
  const input = screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists', lng }));
  fireEvent.change(input, { target: { files: [new File(['geo'], 'p.zip', { type: 'application/zip' })] } });
  fireEvent.submit(container.querySelector('form') as HTMLFormElement);
}

/** Open the technical disclosure, then read the raw detail span + sibling code span. */
async function readTechnical() {
  const details = await screen.findByTestId('upload-error-technical-details') as HTMLDetailsElement;
  if (!details.open) {
    fireEvent.click(within(details).getByTestId('upload-error-technical-summary'));
  }
  const technical = await screen.findByTestId('upload-error-technical');
  return {
    raw: technical.querySelector('.new-list-error-raw')?.textContent ?? null,
    code: technical.querySelector('.new-list-error-code')?.textContent ?? null,
  };
}

const detailKey = (k: string, lng: string) => i18n.t(`upload.detail.${k}`, { ns: 'lists', lng });

describe('NewListShell FE-authored error detail is localized', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
  });

  it('committed list missing (INTERNAL) renders the fr catalog detail, never English', async () => {
    vi.mocked(submitUpload).mockResolvedValue({ job_id: JOB_ID, list_id: LIST_ID, state: 'queued' });
    vi.mocked(getUploadJobStatus).mockResolvedValue(statusPayload({ state: 'done' }) as never);
    vi.mocked(getLists).mockResolvedValue([] as never); // list_id absent -> FE-authored detail

    const { container } = renderShell('fr');
    startUpload(container, 'fr');

    expect((await screen.findByTestId('upload-error-technical-summary')).textContent)
      .toBe(detailKey('technicalDetails', 'fr'));

    const { raw, code } = await readTechnical();
    expect(raw).toBe(detailKey('committedListMissing', 'fr'));
    expect(raw).not.toBe('Committed list not found.');
    expect(code).toBe('INTERNAL');
  });

  it('locale discrimination control: the same path renders the en catalog value', async () => {
    vi.mocked(submitUpload).mockResolvedValue({ job_id: JOB_ID, list_id: LIST_ID, state: 'queued' });
    vi.mocked(getUploadJobStatus).mockResolvedValue(statusPayload({ state: 'done' }) as never);
    vi.mocked(getLists).mockResolvedValue([] as never);

    const { container } = renderShell('en');
    startUpload(container, 'en');

    const { raw, code } = await readTechnical();
    expect(raw).toBe(detailKey('committedListMissing', 'en'));
    expect(raw).not.toBe(detailKey('committedListMissing', 'fr'));
    expect(code).toBe('INTERNAL');
  });

  it('poll 404 (HTTP_404) renders the fr catalog detail, never English', async () => {
    vi.mocked(submitUpload).mockResolvedValue({ job_id: JOB_ID, list_id: LIST_ID, state: 'queued' });
    // First tick throws 404 -> the pollOnce catch intercepts it directly.
    vi.mocked(getUploadJobStatus).mockRejectedValue(new ApiError(404, 'job vanished server-side'));

    const { container } = renderShell('fr');
    startUpload(container, 'fr');

    const { raw, code } = await readTechnical();
    expect(raw).toBe(detailKey('uploadUnavailable', 'fr'));
    expect(raw).not.toBe('This upload is no longer available');
    // The server's own message is DISCARDED on this path — it must not leak through.
    expect(raw).not.toBe('job vanished server-side');
    expect(code).toBe('HTTP_404');
  });

  it('applyError non-Error throw (NETWORK_ERROR) renders the fr catalog detail', async () => {
    // Driven through a DIRECT applyError call site (onCommit). NOT via pollOnce:
    // a non-ApiError throw there only reaches applyError after 5 consecutive
    // failures (retryRef.current >= 5).
    vi.mocked(submitUpload).mockResolvedValue({ job_id: JOB_ID, list_id: LIST_ID, state: 'queued' });
    vi.mocked(getUploadJobStatus).mockResolvedValue(statusPayload({ state: 'awaiting_commit' }) as never);
    vi.mocked(commitUpload).mockRejectedValue('boom'); // non-Error, non-ApiError

    const { localeI18n, container } = renderShell('fr');
    startUpload(container, 'fr');

    const commit = await screen.findByRole('button', {
      name: localeI18n.t('upload.commitList', { ns: 'lists', lng: 'fr' }),
    });
    fireEvent.click(commit);

    const { raw, code } = await readTechnical();
    expect(raw).toBe(detailKey('uploadFailed', 'fr'));
    expect(raw).not.toBe('Upload failed. Please try again.');
    expect(code).toBe('NETWORK_ERROR');
  });

  it('provenance control: applyError ApiError branch renders the SERVER string verbatim, untranslated', async () => {
    // A non-404 status is required so the pollOnce 404 interceptor cannot be
    // mistaken for this branch. This message is server-supplied (`err.message`
    // = the response `detail`), so it must survive byte-for-byte under `fr`.
    const SERVER_MESSAGE = 'quota exceeded: parcel budget';

    vi.mocked(submitUpload).mockResolvedValue({ job_id: JOB_ID, list_id: LIST_ID, state: 'queued' });
    vi.mocked(getUploadJobStatus).mockResolvedValue(statusPayload({ state: 'awaiting_commit' }) as never);
    vi.mocked(commitUpload).mockRejectedValue(new ApiError(500, SERVER_MESSAGE));

    const { localeI18n, container } = renderShell('fr');
    startUpload(container, 'fr');

    const commit = await screen.findByRole('button', {
      name: localeI18n.t('upload.commitList', { ns: 'lists', lng: 'fr' }),
    });
    fireEvent.click(commit);

    const { raw, code } = await readTechnical();
    expect(raw).toBe(SERVER_MESSAGE);
    expect(code).toBe('HTTP_500');

    // It must not have been swapped for ANY catalog value — a blanket
    // "localize every message" implementation dies right here.
    for (const k of ['committedListMissing', 'uploadUnavailable', 'uploadFailed']) {
      expect(raw).not.toBe(detailKey(k, 'fr'));
      expect(raw).not.toBe(detailKey(k, 'en'));
    }
  });

  it('error codes are unchanged (no remapping)', async () => {
    vi.mocked(submitUpload).mockResolvedValue({ job_id: JOB_ID, list_id: LIST_ID, state: 'queued' });
    vi.mocked(getUploadJobStatus).mockResolvedValue(statusPayload({ state: 'done' }) as never);
    vi.mocked(getLists).mockResolvedValue([] as never);

    const { container } = renderShell('fr');
    startUpload(container, 'fr');

    await waitFor(async () => {
      expect((await readTechnical()).code).toBe('INTERNAL');
    });
  });
});
