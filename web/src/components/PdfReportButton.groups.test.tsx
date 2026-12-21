// SPDX-License-Identifier: Apache-2.0
//
// The report choice. One integrated report or a standalone report per analytic group; F-1 per section;
// each report's compose meta, file name, attribution and "Data used"; the EF pair's legend and caption.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import PdfReportButton, { type PdfReportGroupsWiring } from './PdfReportButton';
import type { PdfDataSections } from '../lib/pdfReportData';
import type { PdfLegendSnapshot } from '../lib/pdfLegend';
import type { PdfCaptureResult } from '../lib/pdfCapture';

vi.mock('../api/endpoints', () => ({
  getExportPermission: vi.fn(),
  downloadPdfReport: vi.fn(),
  getEfLocationYears: vi.fn(),
}));
vi.mock('../api/attribution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/attribution')>();
  return { ...actual, getAttribution: vi.fn() };
});
vi.mock('../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfReport')>();
  return { ...actual, composePdfReport: vi.fn(() => new Blob(['pdf'], { type: 'application/pdf' })) };
});

import { getExportPermission, getEfLocationYears, downloadPdfReport } from '../api/endpoints';
import { getAttribution } from '../api/attribution';
import { composePdfReport } from '../lib/pdfReport';

const PERMITTED = { permitted: true, reason: null, list_status: 'COMPLETE', computed: 1, total: 1, counts_trustworthy: true } as const;
const withEf = { ef: { heading: 'EF', payload: { kind: 'measured', rows: [] } } } as unknown as PdfDataSections;
const row = (status: string) => ({ year: 2025, row: { location_id: 7, status } });
const duOf = (id: string) => ({ vintage: id }) as never;

const canvases = (tag: string) => ({ left: document.createElement('canvas'), right: document.createElement('canvas'), tag });
const pairs: Record<string, ReturnType<typeof canvases>> = {};
const EF_LEGEND: PdfLegendSnapshot = {
  group: 'ef',
  ef: { years: [2002, 2003], anchor: 'absolute', latestYear: 2025, windowYears: 20 },
  efRangeLine: '2002-2003',
  rows: [],
  lossYearsLine: null,
  alertRangeLine: null,
  subPixelPresenceDisclosed: false,
  resolution: null,
};
const POST_LEGEND: PdfLegendSnapshot = { ...EF_LEGEND, group: 'post2020_alerts', ef: undefined, efRangeLine: null, lossYearsLine: '2021-2024' };

const setShownGroup = vi.fn();
const capture = vi.fn();
const readLegendFor = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(pairs)) delete pairs[k];
  vi.mocked(getExportPermission).mockResolvedValue(PERMITTED);
  vi.mocked(getEfLocationYears).mockResolvedValue([row('ok')] as never);
  vi.mocked(getAttribution).mockResolvedValue({
    accessed_on: '2026-10-01', synthetic: false, entries: [{ level: 0, text: 'cite' }], lines: [], datasets: [], method_note: '', terms_url: '',
  });
  readLegendFor.mockImplementation((g: string) => (g === 'ef' ? EF_LEGEND : POST_LEGEND));
  // The capture follows the group the button last switched to (the sidebar map's group at the capture instant).
  let shown = 'post2020_alerts';
  setShownGroup.mockImplementation((g: string) => { shown = g; });
  capture.mockImplementation(async (_n: unknown, o: { readLegend: () => PdfLegendSnapshot | null }) => {
    const p = canvases(shown);
    pairs[shown] = p;
    return { left: p.left, right: p.right, scale: 1, legend: o.readLegend() } as unknown as PdfCaptureResult;
  });
});

function renderButton(groupsOver: Partial<PdfReportGroupsWiring> = {}) {
  const assemble = vi.fn(() => withEf);
  render(
    <I18nextProvider i18n={i18n}>
      <PdfReportButton
        listId="demo-001"
        locId={7}
        analysis="post2020"
        mapRoot={document.createElement('div')}
        capture={capture as never}
        sections={{} as PdfDataSections}
        ef={{ assemble }}
        dataUsed={duOf('main')}
        groups={{
          available: ['post2020_alerts', 'ef'],
          efPending: false,
          shownGroup: 'post2020_alerts',
          setShownGroup,
          readLegendFor,
          dataUsedEf: duOf('ef'),
          ...groupsOver,
        }}
      />
    </I18nextProvider>,
  );
  fireEvent.click(screen.getByTestId('pdf-report-button'));
}
const choose = (c: 'integrated' | 'post2020_alerts' | 'ef') => fireEvent.click(screen.getByTestId(`pdf-report-choice-${c}`));
const composeMeta = () => vi.mocked(composePdfReport).mock.calls[0][1] as any;
const composePanels = () => vi.mocked(composePdfReport).mock.calls[0][0] as any;

describe('F-1 per section', () => {
  it('EF pending: the integrated report refuses naming EF, with no capture and no switch', async () => {
    vi.mocked(getEfLocationYears).mockResolvedValue([row('pending')] as never);
    renderButton();
    choose('integrated');
    const err = await screen.findByTestId('pdf-report-error');
    expect(err.getAttribute('data-refusal')).toBe('f1');
    expect(err.textContent).toBe(i18n.t('report.groupProcessing', { ns: 'map', group: i18n.t('report.groupNameEf', { ns: 'map' }) }));
    expect(err.textContent).toContain('Emissions factors is still processing for this location');
    expect(capture).not.toHaveBeenCalled();
    expect(setShownGroup).not.toHaveBeenCalled();
    expect(composePdfReport).not.toHaveBeenCalled();
  });

  it('EF pending: the Post standalone report proceeds and carries only the Post group', async () => {
    vi.mocked(getEfLocationYears).mockResolvedValue([row('pending')] as never);
    renderButton();
    choose('post2020_alerts');
    await waitFor(() => expect(composePdfReport).toHaveBeenCalledTimes(1));
    expect(composeMeta().reportGroups).toEqual(['post2020_alerts']);
    expect(getEfLocationYears).not.toHaveBeenCalled();
    expect(setShownGroup).not.toHaveBeenCalled();
  });

  it('post2020 refused: every entry refuses as today', async () => {
    vi.mocked(getExportPermission).mockResolvedValue({ ...PERMITTED, permitted: false, reason: 'LOCATION_NOT_FINISHED' } as never);
    for (const c of ['integrated', 'post2020_alerts', 'ef'] as const) {
      vi.clearAllMocks();
      document.body.innerHTML = '';
      vi.mocked(getExportPermission).mockResolvedValue({ ...PERMITTED, permitted: false, reason: 'LOCATION_NOT_FINISHED' } as never);
      renderButton();
      choose(c);
      const err = await screen.findByTestId('pdf-report-error');
      expect(err.getAttribute('data-refusal')).toBe('f1');
      expect(err.textContent).toBe(i18n.t('completeness.exportNotFinished', { ns: 'common' }));
      expect(capture).not.toHaveBeenCalled();
      expect(composePdfReport).not.toHaveBeenCalled();
    }
  });
});

describe('compose per report', () => {
  it('integrated: both groups, the Post pair as panels, the EF pair as efMapPair, detail_ef, both Data used blocks, today’s name', async () => {
    renderButton();
    choose('integrated');
    await waitFor(() => expect(composePdfReport).toHaveBeenCalledTimes(1));
    const m = composeMeta();
    expect(m.reportGroups).toEqual(['post2020_alerts', 'ef']);
    expect(composePanels()[0].canvas).toBe(pairs.post2020_alerts.left);
    expect(m.efMapPair.panels[0].canvas).toBe(pairs.ef.left);
    expect(m.efMapPair.panels[1].canvas).toBe(pairs.ef.right);
    expect(getAttribution).toHaveBeenCalledWith('demo-001', 'detail_ef');
    expect(m.dataUsed.second).toBeDefined();
    expect(setShownGroup.mock.calls.map((c) => c[0])).toEqual(['ef', 'post2020_alerts']);
    expect(downloadPdfReport).toHaveBeenCalledWith('location-7-report.pdf', expect.anything());
  });

  it('Post: only the Post group, detail attribution, its own name', async () => {
    renderButton();
    choose('post2020_alerts');
    await waitFor(() => expect(composePdfReport).toHaveBeenCalledTimes(1));
    const m = composeMeta();
    expect(m.reportGroups).toEqual(['post2020_alerts']);
    expect(m.efMapPair).toBeUndefined();
    expect(m.dataUsed.second).toBeUndefined();
    expect(getAttribution).toHaveBeenCalledWith('demo-001', 'detail');
    expect(downloadPdfReport).toHaveBeenCalledWith('location-7-post2020-alerts-report.pdf', expect.anything());
  });

  it('EF: only the EF group, the EF pair as panels, the ef attribution request, the EF Data used, its own name', async () => {
    renderButton();
    choose('ef');
    await waitFor(() => expect(composePdfReport).toHaveBeenCalledTimes(1));
    const m = composeMeta();
    expect(m.reportGroups).toEqual(['ef']);
    expect(composePanels()[0].canvas).toBe(pairs.ef.left);
    expect(m.efMapPair).toBeUndefined();
    expect(getAttribution).toHaveBeenCalledWith('demo-001', 'ef');
    expect(m.dataUsed.second).toBeUndefined();
    expect(m.dataUsed.lines.join(' ')).toContain('ef');
    expect(m.dataUsed.lines.join(' ')).not.toContain('main');
    expect(setShownGroup.mock.calls.map((c) => c[0])).toEqual(['ef', 'post2020_alerts']);
    expect(downloadPdfReport).toHaveBeenCalledWith('location-7-ef-report.pdf', expect.anything());
  });
});

describe('the EF pair’s legend and caption', () => {
  it('has group ef, the shown range and the EF year bar; no JRC/SBTN row; the caption is the locale string, not the key', async () => {
    renderButton();
    choose('ef');
    await waitFor(() => expect(composePdfReport).toHaveBeenCalledTimes(1));
    expect(readLegendFor).toHaveBeenCalledWith('ef');
    const legend = composeMeta().legend;
    expect(legend.ef.rangeLine).toBe('2002-2003');
    expect(legend.ef.bar.swatches.map((s: { year: number }) => s.year)).toEqual([2002, 2003]);
    expect(legend.ef.caption).toBe(i18n.t('key.efLegendCaption', { ns: 'map' }));
    expect(legend.ef.caption).not.toBe('key.efLegendCaption');
    expect(legend.rows.map((r: { label: string }) => r.label).join(' ')).not.toMatch(/JRC|SBTN/);
  });

  it('the Post pair of the integrated report carries no EF bar', async () => {
    renderButton();
    choose('integrated');
    await waitFor(() => expect(composePdfReport).toHaveBeenCalledTimes(1));
    expect(composeMeta().legend.ef).toBeUndefined();
    expect(composeMeta().efMapPair.legend.ef.caption).toBe(i18n.t('key.efLegendCaption', { ns: 'map' }));
  });
});
