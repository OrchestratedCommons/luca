// SPDX-License-Identifier: Apache-2.0
//
// N2: the report footer's order is the location's order in the tables, and NOTHING when it has none. The old
// fallback put the location id in the order's parentheses (`Zone (1234)`), which reads as a table order the location
// does not have. The header is rendered directly and the PDF button is a capture stub, so the assertion is on the
// props the drawer actually hands the report. Original to LUC Analytics.

import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import i18n from '../lib/i18n';
import type { PdfDataSections } from '../lib/pdfReportData';
import type { LocationDetailWireSafe } from './LocationDetailDrawer.sections';
import { DrawerHeader } from './LocationDetailDrawer.header';

const captured = vi.hoisted(() => ({ props: undefined as undefined | Record<string, unknown> }));
vi.mock('./PdfReportButton', () => ({
  default: (props: Record<string, unknown>) => {
    captured.props = props;
    return <button data-testid="pdf" />;
  },
}));

function detail(overrides: Record<string, unknown> = {}): LocationDetailWireSafe {
  return {
    location_id: 1234,
    name: 'Zone',
    post2020_wire_state: 'Complete',
    alerts_wire_state: 'Complete',
    geometry_geojson: '{"type":"Polygon","coordinates":[]}',
    data_used: null,
    load_order: null,
    ...overrides,
  } as unknown as LocationDetailWireSafe;
}

function renderHeader(currentDetail: LocationDetailWireSafe) {
  render(
    <I18nextProvider i18n={i18n}>
      <DrawerHeader
        listId="L1"
        listName="List"
        locationId={1234}
        analyses={['post2020']}
        rangeArg={undefined}
        isCurrentDetail
        currentDetail={currentDetail}
        vizgridExportReady
        boundaryMapRoot={null}
        pdfSections={{} as PdfDataSections}
        pdfLabels={null}
        readLegend={() => null}
        source={{ readReadiness: () => ({}), subscribeReadiness: () => () => {} } as never}
        pdfMessageSlot={null}
        setPdfMessageSlot={() => {}}
        downloadError={null}
        setDownloadError={() => {}}
        onClose={() => {}}
      />
    </I18nextProvider>,
  );
  return captured.props?.footerInfo as { listName: string; locationName: string; order: number | null };
}

describe('the PDF footer order', () => {
  it('N2: a location with no load order passes NO order, never its id in parentheses', () => {
    const footer = renderHeader(detail());
    expect(footer.locationName).toBe('Zone');
    expect(footer.order).toBeNull();
  });

  it('N2 control: a location with a load order passes the table order (load_order + 1)', () => {
    const footer = renderHeader(detail({ load_order: 4 }));
    expect(footer.order).toBe(5);
  });
});
