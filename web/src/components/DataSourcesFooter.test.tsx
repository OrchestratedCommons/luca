// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DataSourcesFooter from './DataSourcesFooter';
import DataPrivacyNotice from './DataPrivacyNotice';
import i18n from '../lib/i18n';
import { DATA_EXPLORER_URL } from '../api/attribution';

const GNW = 'Global Nature Watch. 2026. World Resources Institute. Accessed on 2026-10-01.';
const TCL_CITATION = 'Hansen, M. C. 2013. High-Resolution Global Maps of 21st-Century Forest Cover Change.';
const GLAD_L = 'Hansen, M.C., A. Krylov, 2016. Humid tropical forest disturbance alerts using Landsat data.';
const DIST_ALERT_1 = 'Hansen, M. 2024. OPERA Land Surface Disturbance Alert (Version 1).';
const DIST_ALERT_2 = 'Pickens, A.H., 2025. Rapid monitoring of global land change.';

const PAYLOAD = {
  accessed_on: '2026-10-01',
  synthetic: false,
  entries: [
    { level: 0, text: GNW },
    { level: 1, text: 'Tree cover loss (CC BY 4.0)' },
    { level: 2, text: TCL_CITATION },
    { level: 0, text: 'Computed with LUC Analytics.' },
    { level: 0, text: 'Use of these data is subject to WRI terms.' },
  ],
  lines: [GNW, 'Tree cover loss (CC BY 4.0)', TCL_CITATION],
  datasets: [{ key: 'tcl', name: 'Tree cover loss', license: 'CC BY 4.0', citations: [TCL_CITATION], components: [] }],
  method_note: 'Computed with LUC Analytics.',
  terms_url: 'https://www.wri.org/about/legal/gnw-shm-tos',
};

const ALERTS_PAYLOAD = {
  ...PAYLOAD,
  datasets: [{
    key: 'alerts',
    name: 'Global Integrated Disturbance Alerts',
    license: 'CC BY 4.0',
    citations: [],
    components: [
      { key: 'gladl', name: 'GLAD-L', citations: [GLAD_L] },
      { key: 'distalert', name: 'DIST-ALERT', citations: [DIST_ALERT_1, DIST_ALERT_2] },
    ],
  }],
};

async function openWith(payload: unknown): Promise<HTMLElement> {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 })));
  const { container } = render(<DataSourcesFooter />);
  const details = container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  await waitFor(() => expect(screen.getByTestId('data-sources-datasets')).toBeTruthy());
  return container;
}

afterEach(() => vi.unstubAllGlobals());

describe('DataSourcesFooter', () => {
  it('loads the attribution when opened and shows the general line, the datasets and the terms link', async () => {
    await openWith(PAYLOAD);
    expect(screen.getByTestId('data-sources-lead').textContent).toBe(GNW);
    expect(screen.getByTestId('data-sources-datasets').children).toHaveLength(1);
    expect(screen.getByText('Tree cover loss (CC BY 4.0)')).toBeTruthy();
    expect(screen.getByText(TCL_CITATION)).toBeTruthy();
    const terms = screen.getByRole('link', { name: i18n.t('dataSources.terms', { ns: 'common' }) });
    expect(terms.getAttribute('href')).toBe(PAYLOAD.terms_url);
    expect(screen.getByText(i18n.t('dataSources.independent', { ns: 'common' }))).toBeTruthy();
    const explorer = screen.getByRole('link', { name: i18n.t('dataSources.explorer', { ns: 'common' }) });
    expect(explorer.getAttribute('href')).toBe(DATA_EXPLORER_URL);
  });

  it('nests the alerts components under their one dataset heading', async () => {
    await openWith(ALERTS_PAYLOAD);
    const dataset = screen.getByTestId('data-source-alerts');
    expect(dataset.querySelector('.data-source-name')?.textContent)
      .toBe('Global Integrated Disturbance Alerts (CC BY 4.0)');
    // both components are inside THAT dataset, and each citation is inside its own component
    const gladl = screen.getByTestId('data-source-component-gladl');
    const distalert = screen.getByTestId('data-source-component-distalert');
    expect(dataset.contains(gladl)).toBe(true);
    expect(dataset.contains(distalert)).toBe(true);
    expect(gladl.textContent).toContain('GLAD-L');
    expect(gladl.textContent).toContain(GLAD_L);
    expect(distalert.textContent).toContain(DIST_ALERT_1);
    expect(distalert.textContent).toContain(DIST_ALERT_2);
    // the dataset's name appears once, never repeated in front of each citation
    expect(screen.getAllByText('Global Integrated Disturbance Alerts (CC BY 4.0)')).toHaveLength(1);
  });

  it('asks for the block that includes the emissions datasets, so the panel lists them', async () => {
    const emissions = {
      key: 'emissions',
      name: 'Gross emissions (forest carbon flux model)',
      license: 'CC BY 4.0',
      citations: ['Harris, N. L., et al. (2021).'],
      components: [],
    };
    // the server adds emissions only to the detail_ef block, as ANALYSIS_DATASETS does
    const fetchMock = vi.fn((url: string) => {
      const withEf = new URL(url, 'http://x').searchParams.get('analysis') === 'detail_ef';
      const body = withEf ? { ...PAYLOAD, datasets: [...PAYLOAD.datasets, emissions] } : PAYLOAD;
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<DataSourcesFooter />);
    const details = container.querySelector('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await waitFor(() => expect(screen.getByTestId('data-sources-datasets')).toBeTruthy());
    expect(String(fetchMock.mock.calls[0][0])).toContain('analysis=detail_ef');
    expect(screen.getByTestId('data-source-emissions').querySelector('.data-source-name')?.textContent)
      .toBe('Gross emissions (forest carbon flux model) (CC BY 4.0)');
  });

  it('says so when the attribution cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 500 })));
    const { container } = render(<DataSourcesFooter />);
    const details = container.querySelector('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(i18n.t('dataSources.failed', { ns: 'common' })));
  });
});

describe('DataPrivacyNotice', () => {
  it('names WRI as the source, then explains direct reads, the local-copy option and who is billed', () => {
    render(<DataPrivacyNotice />);
    const text = screen.getByTestId('settings-data-notice').textContent ?? '';
    expect(text).toContain('WRI is the source of the datasets');
    expect(screen.getByRole('link').getAttribute('href')).toBe(DATA_EXPLORER_URL);
    expect(text).toContain('storage logs record which parts of the dataset were requested');
    expect(text).toContain('Download a copy to this computer');
    expect(text).toContain('publicly accessible to anyone who accepts Requester Pays. It is not free to access');
    expect(text).toContain('every request and every byte transferred, including every download, is billed to your own AWS account');
  });
});
