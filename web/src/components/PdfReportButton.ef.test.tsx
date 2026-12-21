// SPDX-License-Identifier: Apache-2.0
//
// A list with the emissions factors: the report needs that analysis finished for the location (a second export
// permission), carries its page, and cites the emissions data. A list without it does none of that.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import PdfReportButton from './PdfReportButton';
import type { PdfDataSections } from '../lib/pdfReportData';

vi.mock('../api/endpoints', () => ({
  getExportPermission: vi.fn(),
  downloadPdfReport: vi.fn(),
  getEfLocationYears: vi.fn(),
}));
vi.mock('../api/attribution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/attribution')>();
  return { ...actual, getAttribution: vi.fn() };
});
vi.mock('../lib/pdfCapture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfCapture')>();
  return { ...actual, captureReportPanels: vi.fn(), setZarrVeil: vi.fn(() => () => {}) };
});
vi.mock('../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfReport')>();
  return { ...actual, composePdfReport: vi.fn(() => new Blob(['pdf'], { type: 'application/pdf' })) };
});

import { getExportPermission, getEfLocationYears, downloadPdfReport } from '../api/endpoints';
import { getAttribution } from '../api/attribution';
import { composePdfReport } from '../lib/pdfReport';
import { captureReportPanels } from '../lib/pdfCapture';

const canvas = (): HTMLCanvasElement => document.createElement('canvas');
const PERMITTED = {
  permitted: true, reason: null, list_status: 'COMPLETE', computed: 1, total: 1, counts_trustworthy: true,
} as const;
const withEf = { ...({} as PdfDataSections), ef: { heading: 'EF' } } as unknown as PdfDataSections;
const row = (status: string) => ({ year: 2025, row: { location_id: 7, status } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getExportPermission).mockResolvedValue(PERMITTED);
  vi.mocked(captureReportPanels).mockResolvedValue({ left: canvas(), right: canvas(), scale: 1, legend: null });
  vi.mocked(getAttribution).mockResolvedValue({
    accessed_on: '2026-10-01', synthetic: false, entries: [{ level: 0, text: 'cite' }], lines: [], datasets: [],
    method_note: '', terms_url: '',
  });
  vi.mocked(getEfLocationYears).mockResolvedValue([row('ok')] as never);
});

function renderButton(ef?: { assemble: (i: unknown) => PdfDataSections }) {
  render(
    <I18nextProvider i18n={i18n}>
      <PdfReportButton
        listId="demo-001"
        locId={7}
        analysis="post2020"
        sections={{} as PdfDataSections}
        ef={ef as never}
      />
    </I18nextProvider>,
  );
  fireEvent.click(screen.getByTestId('pdf-report-button'));
}

describe('PdfReportButton emissions factors', () => {
  it('a list without the analysis makes no ef permission check, fetches no factors and asks for the detail citation', async () => {
    renderButton();
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    expect(getExportPermission).toHaveBeenCalledTimes(1);
    expect(getEfLocationYears).not.toHaveBeenCalled();
    expect(getAttribution).toHaveBeenCalledWith('demo-001', 'detail');
  });

  it('a list with the analysis checks the ef permission for the location, builds the page and cites detail_ef', async () => {
    const assemble = vi.fn(() => withEf);
    renderButton({ assemble });
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    expect(getExportPermission).toHaveBeenCalledWith('demo-001', 'ef', undefined, undefined, 7);
    expect(assemble).toHaveBeenCalledWith({ inScope: true, years: [row('ok')] });
    expect((vi.mocked(composePdfReport).mock.calls[0][1] as { sections: unknown }).sections).toBe(withEf);
    expect(getAttribution).toHaveBeenCalledWith('demo-001', 'detail_ef');
    expect(downloadPdfReport).toHaveBeenCalled();
  });

  it('a refused ef permission refuses the report: no file, no page dropped silently', async () => {
    vi.mocked(getExportPermission).mockImplementation(async (_id, analysis) =>
      analysis === 'ef' ? { ...PERMITTED, permitted: false, reason: 'LOCATION_NOT_FINISHED' } as never : PERMITTED);
    renderButton({ assemble: vi.fn(() => withEf) });
    const err = await screen.findByTestId('pdf-report-error');
    expect(err.getAttribute('data-refusal')).toBe('f1');
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });

  it('a year still pending refuses the report rather than drawing a processing row', async () => {
    vi.mocked(getEfLocationYears).mockResolvedValue([row('pending')] as never);
    renderButton({ assemble: vi.fn(() => withEf) });
    const err = await screen.findByTestId('pdf-report-error');
    expect(err.getAttribute('data-refusal')).toBe('f1');
    expect(composePdfReport).not.toHaveBeenCalled();
  });

  it('the fallback citation names the emissions data for a list with the analysis only', async () => {
    vi.mocked(getAttribution).mockRejectedValue(new Error('offline'));
    renderButton({ assemble: vi.fn(() => withEf) });
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    const meta = vi.mocked(composePdfReport).mock.calls[0][1] as { attribution: { entries: { text: string }[] } };
    expect(meta.attribution.entries.map((e) => e.text).join(' ')).toContain('Harris et al. 2021');
  });
});
