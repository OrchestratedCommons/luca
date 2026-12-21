// SPDX-License-Identifier: Apache-2.0

// The Location Details drawer's two download actions.
//   - Each button names its FORMAT, in every locale.
//   - The relabelled CSV button reuses the pre-existing export handler unchanged.
//   - Both are VISIBLE but DISABLED (with the processing explanation) until the
//     location's post2020 analysis is finished.
//   - The retired `drawer.download` key is gone from all five lists.json catalogs.
//
// This file is jsdom (no real layout); the real-layout checks live in
// LocationDetailDrawer.downloadActions.browser.test.tsx.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { I18nextProvider } from 'react-i18next';
import i18n, { supportedLngs } from '../lib/i18n';
import LocationDetailDrawer from './LocationDetailDrawer';
import { ApiError } from '../api/client';

const __dirname = dirname(fileURLToPath(import.meta.url));

vi.mock('../api/endpoints', async () => {
  const actual = await vi.importActual<typeof import('../api/endpoints')>('../api/endpoints');
  return {
    ...actual,
    getLocationDetail: vi.fn(),
    updateLocation: vi.fn(),
    getLocationExportUrl: vi.fn(() => '/api/lists/list-1/locations/10/export'),
    downloadCsv: vi.fn(() => Promise.resolve()),
    getExportPermission: vi.fn(async () => ({ permitted: true })),
    downloadPdfReport: vi.fn(),
    // The grid store is the only map path: the drawer's map always asks,
    // so both routes are stubbed and neither can fall through to a real request.
    getVizCells: vi.fn(),
    postVizEnsure: vi.fn(),
  };
});

// NO `vizgridAnalysisStateFor` MOCK HERE. The whole point of
// this suite's fixtures is that they carry NO geometry, so the real derivation must be what decides
// the PDF guard: a mock pinned to READY would hide a regression (a geometry-less Complete
// Location's button disabled for good) and make the suite green against behaviour that no longer
// shipped. `vizgridExportReady` treats no-geometry as not needing the grid read, and this suite
// exercises that path through the REAL `vizgridAnalysisStateFor`.

import {
  getLocationDetail,
  getLocationExportUrl,
  downloadCsv,
  getExportPermission,
  getVizCells,
  postVizEnsure,
} from '../api/endpoints';

const EXPORT_URL = '/api/lists/list-1/locations/10/export';
const CSV_LABEL = (lng?: string) => i18n.t('actions.downloadCsv', { ns: 'common', lng });
const PDF_LABEL = (lng?: string) => i18n.t('actions.downloadPdfReport', { ns: 'map', lng });

const makeDetail = (post2020: string | null, alerts: string | null = 'Complete') => ({
  location_id: 10,
  name: 'Loc 10',
  total_area_ha: 100,
  centroid_lat: null,
  centroid_lon: null,
  post2020_wire_state: post2020,
  alerts_wire_state: alerts,
  loss_by_year_sbtn: { 2021: 1.25 },
  loss_by_year_jrc: { 2021: 2.5 },
  drivers: {},
  alert_area_ha: 12,
  sbtn_alert_area_ha: 8,
  jrc_alert_area_ha: 4,
  window_start: null,
  window_end: null,
  dominant_driver: null,
  is_tie: false,
});

const header = (): HTMLElement => {
  const el = document.querySelector('.drawer-header');
  if (!el) throw new Error('no .drawer-header in the DOM');
  return el as HTMLElement;
};

const downloadButtons = (): HTMLElement[] =>
  Array.from(header().querySelectorAll<HTMLElement>('button.download-button'));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getLocationExportUrl).mockReturnValue(EXPORT_URL);
  vi.mocked(downloadCsv).mockResolvedValue(undefined);
  vi.mocked(getExportPermission).mockResolvedValue({ permitted: true } as never);
  // The grid store is the only map path: the drawer's map always asks.
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: 'job-1', job_state: 'ready' } as never);
  vi.mocked(getVizCells).mockResolvedValue({ layers: [] } as never);
});

describe('the drawer names each download by format and gates it on a finished analysis', () => {
  // Labels
  it('labels each download by format in every locale', async () => {
    const enCsv = i18n.t('actions.downloadCsv', { ns: 'common', lng: 'en' });
    const enPdf = i18n.t('actions.downloadPdfReport', { ns: 'map', lng: 'en' });
    for (const lng of supportedLngs) {
      // An EN fallback must FAIL, so each non-en label is checked against the en string.
      if (lng !== 'en') {
        expect(CSV_LABEL(lng), `${lng}: downloadCsv is localized, not an EN fallback`).not.toBe(enCsv);
        expect(PDF_LABEL(lng), `${lng}: downloadPdfReport is localized, not an EN fallback`).not.toBe(enPdf);
      }
      vi.mocked(getLocationDetail).mockResolvedValue(makeDetail('Complete') as never);
      const localeI18n = i18n.cloneInstance({ lng });
      const { unmount } = render(
        <I18nextProvider i18n={localeI18n}>
          <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />
        </I18nextProvider>,
      );
      try {
        await screen.findByText('Loc 10');
        const buttons = downloadButtons();
        // exactly the two download actions, in the format order CSV then PDF
        expect(buttons.map((b) => b.textContent), `${lng}: exactly two download buttons, in order`).toEqual([
          CSV_LABEL(lng),
          PDF_LABEL(lng),
        ]);
        // Each name carries its FORMAT token, so a bare localized "Descargar"/"Baixar" fails.
        expect(buttons[0].textContent, `${lng}: CSV button names its format`).toMatch(/CSV/);
        expect(buttons[1].textContent, `${lng}: PDF button names its format`).toMatch(/PDF/);
        // and each is reachable by its own accessible name (no bare "Download")
        expect(within(header()).getByRole('button', { name: CSV_LABEL(lng) })).toBe(buttons[0]);
        expect(within(header()).getByRole('button', { name: PDF_LABEL(lng) })).toBe(buttons[1]);
        expect(within(header()).queryByRole('button', { name: 'Download' }), `${lng}: no bare "Download"`).toBeNull();
      } finally {
        unmount();
      }
    }
  });

  // Export handler
  it('csv click reuses the location export handler', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(makeDetail('Complete') as never);
    render(<LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />);

    const csv = await screen.findByRole('button', { name: CSV_LABEL('en') });
    expect((csv as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: PDF_LABEL('en') }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(csv);
    await waitFor(() => expect(vi.mocked(downloadCsv)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(getLocationExportUrl)).toHaveBeenCalledWith('list-1', 10, undefined);
    expect(vi.mocked(downloadCsv)).toHaveBeenCalledWith(EXPORT_URL, 'location-10-detail.csv');

    // A rejected download still surfaces the server's export message (unchanged handler).
    vi.mocked(downloadCsv).mockRejectedValueOnce(
      new ApiError(409, 'Export blocked', 'EXPORT_NOT_FINISHED'),
    );
    fireEvent.click(csv);
    const expected = i18n.t('completeness.exportNotFinished', { ns: 'common' });
    const errorNode = await screen.findByText(expected, { selector: '.location-edit-error' });
    expect(errorNode.textContent).toBe(expected);
  });

  // Disabled until finished
  it('both downloads disabled with the processing explanation until the analysis is finished', async () => {
    const unfinished: Array<string | null> = ['Idle', 'Requested', 'Processing', 'Failed', 'Stale', null];

    for (const state of unfinished) {
      vi.mocked(getLocationDetail).mockResolvedValue(makeDetail(state) as never);
      const { unmount } = render(
        <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />,
      );
      try {
        await screen.findByText('Loc 10');
        const csv = within(header()).getByRole('button', { name: CSV_LABEL('en') });
        const pdf = within(header()).getByRole('button', { name: PDF_LABEL('en') });
        expect((csv as HTMLButtonElement).disabled, `${state}: CSV present but disabled`).toBe(true);
        expect((pdf as HTMLButtonElement).disabled, `${state}: PDF present but disabled`).toBe(true);

        // the processing explanation is visible in the HEADER area (never only in the body)
        const explanation = i18n.t(
          state == null ? 'wire.state.unavailable' : `wire.state.${String(state).toLowerCase()}`,
          { ns: 'common' },
        );
        expect(within(header()).getByText(explanation), `${state}: header explanation`).toBeTruthy();

        fireEvent.click(csv);
        fireEvent.click(pdf);
        expect(vi.mocked(downloadCsv), `${state}: no CSV export`).not.toHaveBeenCalled();
        expect(vi.mocked(getExportPermission), `${state}: no PDF export request`).not.toHaveBeenCalled();
      } finally {
        unmount();
      }
    }

    // Complete enables BOTH.
    //
    // This is the real-derivation case. The fixture has NO `geometry_geojson`, so the readiness loop never runs
    // and the real `vizgridAnalysisStateFor` answers PENDING; `vizgridExportReady` must still be true because a
    // no-geometry Location's export path is the fail-fast `mapRoot === null` one, not the grid read. Reverting the
    // product fix makes this assertion fail, which makes it a witness rather than a mock echo.
    vi.mocked(getLocationDetail).mockResolvedValue(makeDetail('Complete') as never);
    render(<LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />);
    await screen.findByText('Loc 10');
    expect((within(header()).getByRole('button', { name: CSV_LABEL('en') }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(header()).getByRole('button', { name: PDF_LABEL('en') }) as HTMLButtonElement).disabled).toBe(false);
  });

  // Alerts-only list
  it('alerts-only list keeps its CSV export and never renders a PDF button', async () => {
    // The list declares ONLY alerts, so the server chokepoint (DETAIL_ANALYSES ∩ declared)
    // gates the CSV on alerts alone. post2020 is never measured here.
    vi.mocked(getLocationDetail).mockResolvedValue(makeDetail('Idle', 'Complete') as never);
    const { unmount } = render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} analyses={['alerts']} />,
    );
    await screen.findByText('Loc 10');
    const csv = within(header()).getByRole('button', { name: CSV_LABEL('en') });
    expect((csv as HTMLButtonElement).disabled, 'alerts Complete: CSV enabled').toBe(false);
    expect(
      within(header()).queryByRole('button', { name: PDF_LABEL('en') }),
      'no PDF button when post2020 is out of scope',
    ).toBeNull();
    fireEvent.click(csv);
    await waitFor(() => expect(vi.mocked(downloadCsv)).toHaveBeenCalledTimes(1));
    unmount();
    vi.mocked(downloadCsv).mockClear();

    // alerts still Processing: CSV disabled, with the ALERTS explanation in the header.
    vi.mocked(getLocationDetail).mockResolvedValue(makeDetail(null, 'Processing') as never);
    render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} analyses={['alerts']} />,
    );
    await screen.findByText('Loc 10');
    const csv2 = within(header()).getByRole('button', { name: CSV_LABEL('en') });
    expect((csv2 as HTMLButtonElement).disabled, 'alerts Processing: CSV disabled').toBe(true);
    const explanation = within(header()).getByText(i18n.t('wire.state.processing', { ns: 'common' }));
    // The disabled button is programmatically tied to the reason.
    expect(csv2.getAttribute('aria-describedby')).toBe(explanation.id);
    fireEvent.click(csv2);
    expect(vi.mocked(downloadCsv), 'alerts Processing: no CSV export').not.toHaveBeenCalled();
  });

  it('both analyses declared: CSV waits for alerts, PDF only for post2020', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(makeDetail('Complete', 'Processing') as never);
    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
        analyses={['post2020', 'alerts']}
      />,
    );
    await screen.findByText('Loc 10');
    const csv = within(header()).getByRole('button', { name: CSV_LABEL('en') });
    const pdf = within(header()).getByRole('button', { name: PDF_LABEL('en') });
    expect((csv as HTMLButtonElement).disabled, 'alerts still Processing: CSV disabled (server parity)').toBe(true);
    expect((pdf as HTMLButtonElement).disabled, 'post2020 Complete: PDF enabled').toBe(false);
    expect(within(header()).getByText(i18n.t('wire.state.processing', { ns: 'common' }))).toBeTruthy();
  });

  // Retired key
  it('drawer.download key is retired', () => {
    for (const lng of supportedLngs) {
      const catalog = JSON.parse(
        readFileSync(resolve(__dirname, `../locales/${lng}/lists.json`), 'utf-8'),
      ) as { drawer?: Record<string, unknown> };
      expect(catalog.drawer, `${lng}/lists.json has a drawer block`).toBeTruthy();
      expect(
        Object.prototype.hasOwnProperty.call(catalog.drawer, 'download'),
        `${lng}/lists.json still carries drawer.download`,
      ).toBe(false);
    }
    // the component that used to render it no longer references the retired key
    const source = readFileSync(resolve(__dirname, 'LocationDetailDrawer.tsx'), 'utf-8');
    expect(source.includes('drawer.download')).toBe(false);
  });
});
