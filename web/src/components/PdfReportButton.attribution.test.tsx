// SPDX-License-Identifier: Apache-2.0
//
// Every PDF report carries the data attribution: the lines served by GET /api/attribution, or the
// fallback block when that read fails, never nothing.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import PdfReportButton from './PdfReportButton';

vi.mock('../api/endpoints', () => ({
  getExportPermission: vi.fn(),
  downloadPdfReport: vi.fn(),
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

import { getExportPermission } from '../api/endpoints';
import { getAttribution } from '../api/attribution';
import { composePdfReport } from '../lib/pdfReport';
import { captureReportPanels } from '../lib/pdfCapture';

const canvas = (): HTMLCanvasElement => document.createElement('canvas');

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getExportPermission).mockResolvedValue({
    permitted: true, reason: null, list_status: 'COMPLETE', computed: 1, total: 1, counts_trustworthy: true,
  });
  vi.mocked(captureReportPanels).mockResolvedValue({ left: canvas(), right: canvas(), scale: 1, legend: null });
});

async function composedAttribution(): Promise<{ heading: string; entries: { level: number; text: string }[] }> {
  render(
    <I18nextProvider i18n={i18n}>
      <PdfReportButton listId="demo-001" analysis="alerts" />
    </I18nextProvider>,
  );
  fireEvent.click(screen.getByTestId('pdf-report-button'));
  await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
  const meta = vi.mocked(composePdfReport).mock.calls[0][1] as { attribution: { heading: string; entries: { level: number; text: string }[] } };
  return meta.attribution;
}

describe('PdfReportButton attribution', () => {
  it('hands the server attribution for this list and analysis to the PDF', async () => {
    vi.mocked(getAttribution).mockResolvedValue({
      accessed_on: '2026-10-01', synthetic: false,
      entries: [{ level: 0, text: 'Global Nature Watch. 2026. World Resources Institute. Accessed on 2026-10-01.' }],
      lines: ['Global Nature Watch. 2026. World Resources Institute. Accessed on 2026-10-01.'],
      datasets: [], method_note: '', terms_url: '',
    });
    const attribution = await composedAttribution();
    expect(getAttribution).toHaveBeenCalledWith('demo-001', 'alerts');
    expect(attribution.heading).toBe(i18n.t('dataSources.citeHeading', { ns: 'common' }));
    expect(attribution.entries).toEqual([{ level: 0, text: 'Global Nature Watch. 2026. World Resources Institute. Accessed on 2026-10-01.' }]);
  });

  it('falls back to the GNW citation when the attribution cannot be read', async () => {
    vi.mocked(getAttribution).mockRejectedValue(new Error('offline'));
    const attribution = await composedAttribution();
    expect(attribution.entries[0].text).toMatch(/^Global Nature Watch\. \d{4}\. World Resources Institute\. Accessed on \d{4}-\d{2}-\d{2}\.$/);
    expect(attribution.entries[1].text).toContain('DATA-ATTRIBUTION.md');
  });
});
