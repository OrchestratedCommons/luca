// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('react-router-dom', () => ({
  Link: ({ children, to }: any) => <a href={to}>{children}</a>,
}));

vi.mock('../../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/endpoints')>()),
  submitUpload: vi.fn(),
}));

import NewListShell from '../../components/NewListShell';
import * as endpoints from '../../api/endpoints';
import type { UploadError } from '../../types/results';
import {
  getUploadErrorMessage,
  getUploadErrorCopy,
  UPLOAD_ERROR_FALLBACK,
  UPLOAD_ERROR_CLIENT_FALLBACK,
} from '../../lib/uploadErrors';

const pickFile = (name = 'sites.geojson') => {
  const input = screen.getByLabelText('Upload file') as HTMLInputElement;
  const f = new File(['{}'], name, { type: 'application/geo+json' });
  fireEvent.change(input, { target: { files: [f] } });
  return f;
};

const submit = () => {
  fireEvent.click(screen.getByRole('button', { name: /upload/i }));
};

beforeEach(() => {
  vi.mocked(endpoints.submitUpload).mockReset();
});

describe('upload error humanization', () => {
  it('taxonomy code is friendly primary and raw code is technical', async () => {
    vi.mocked(endpoints.submitUpload).mockRejectedValue({
      status: 415,
      code: 'UNSUPPORTED_FORMAT',
      message: 'Unsupported file type: .txt',
      detail: {},
    } as UploadError);

    render(<NewListShell />);
    pickFile('notes.txt');
    submit();

    const localized = getUploadErrorCopy('UNSUPPORTED_FORMAT');
    const userFacing = await screen.findByTestId('upload-error-user-facing');
    expect(screen.getByTestId('upload-error-title').textContent).toBe(localized.title);
    expect(screen.getByTestId('upload-error-friendly').textContent).toBe(localized.body);
    expect(screen.getByTestId('upload-error-action').textContent).toBe(localized.action);
    expect(userFacing.textContent).not.toContain('UNSUPPORTED_FORMAT');

    const technical = screen.getByTestId('upload-error-technical');
    expect(technical.textContent).toContain('UNSUPPORTED_FORMAT');
    expect(technical.textContent).toContain('Unsupported file type: .txt');
  });

  it('524 renders friendly primary, not HTTP_524 literal', async () => {
    vi.mocked(endpoints.submitUpload).mockRejectedValue(
      { status: 524, code: 'HTTP_524', message: '', detail: {} } as UploadError,
    );

    render(<NewListShell />);
    pickFile();
    submit();

    const userFacing = await screen.findByTestId('upload-error-user-facing');
    expect(screen.getByTestId('upload-error-friendly').textContent).toBe(UPLOAD_ERROR_FALLBACK);
    expect(userFacing.textContent).not.toContain('HTTP_524');
    expect(screen.getByTestId('upload-error-technical').textContent).toContain('HTTP_524');
  });

  it('network error has dedicated friendly primary copy', async () => {
    vi.mocked(endpoints.submitUpload).mockRejectedValue(
      { status: 0, code: 'NETWORK_ERROR', message: 'x', detail: {} } as UploadError,
    );

    render(<NewListShell />);
    pickFile();
    submit();

    const localized = getUploadErrorCopy('NETWORK_ERROR');
    await screen.findByTestId('upload-error-user-facing');
    expect(screen.getByTestId('upload-error-title').textContent).toBe(localized.title);
    expect(screen.getByTestId('upload-error-friendly').textContent).toBe(getUploadErrorMessage('NETWORK_ERROR'));
    expect(screen.getByTestId('upload-error-action').textContent).toBe(localized.action);
  });

  it('detail dictionary still renders in the detail list', async () => {
    vi.mocked(endpoints.submitUpload).mockRejectedValue({
      status: 415,
      code: 'UNSUPPORTED_FORMAT',
      message: 'Unsupported file type: .txt',
      detail: { suffix: '.txt' },
    } as UploadError);

    render(<NewListShell />);
    pickFile('notes.txt');
    submit();

    await screen.findByTestId('upload-error-friendly');
    expect(screen.getByText('suffix')).toBeTruthy();
    expect(screen.getByText('.txt')).toBeTruthy();
  });

  it('non-taxonomy HTTP_4xx gets client-friendly primary copy', async () => {
    vi.mocked(endpoints.submitUpload).mockRejectedValue(
      { status: 429, code: 'HTTP_429', message: 'Too Many Requests', detail: {} } as UploadError,
    );

    render(<NewListShell />);
    pickFile();
    submit();

    const userFacing = await screen.findByTestId('upload-error-user-facing');
    expect(screen.getByTestId('upload-error-friendly').textContent).toBe(UPLOAD_ERROR_CLIENT_FALLBACK);
    expect(userFacing.textContent).not.toContain('HTTP_429');
    expect(screen.getByTestId('upload-error-technical').textContent).toContain('HTTP_429');
  });
});
