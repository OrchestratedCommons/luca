// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import AllLocationsMapButton from './AllLocationsMapButton';

vi.mock('./MapView', () => ({
  __esModule: true,
  default: ({ listId, kind, isOpen, onClose, selectedLocationId, surface }: any) => (
    <div data-testid="overlay-map-test">
      <span data-testid="ov-listid">{listId}</span>
      <span data-testid="ov-kind">{kind}</span>
      <span data-testid="ov-open">{String(isOpen)}</span>
      <span data-testid="ov-selected">{String(selectedLocationId)}</span>
      <span data-testid="ov-surface">{String(surface)}</span>
      <button onClick={onClose}>close-overlay</button>
    </div>
  ),
}));

function renderButton(selectedLocationId: number | null = null) {
  return render(
    <I18nextProvider i18n={i18n}>
      <AllLocationsMapButton listId="demo-list" selectedLocationId={selectedLocationId} />
    </I18nextProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AllLocationsMapButton', () => {
  it('renders exactly one perusal-labelled button, label from actions.viewAllLocations', () => {
    const { getByTestId } = renderButton();
    const btn = getByTestId('all-locations-map-button');
    expect(btn.textContent).toBe(i18n.t('actions.viewAllLocations', { ns: 'map' }));
    expect(btn).toBeInstanceOf(HTMLButtonElement);
  });

  it('no pdf-report-button testid exists anywhere', () => {
    const { container } = renderButton();
    expect(container.querySelector('[data-testid="pdf-report-button"]')).toBeNull();
    expect(container.querySelector('[data-testid="all-locations-map-button"]')).not.toBeNull();
  });

  it('overlay is not mounted until the button is clicked', () => {
    const { queryByTestId } = renderButton();
    expect(queryByTestId('overlay-map-test')).toBeNull();
  });

  it('clicking mounts OverlayMapView with kind polygons, the listId and the selected halo', () => {
    renderButton(42);
    fireEvent.click(screen.getByTestId('all-locations-map-button'));
    expect(screen.getByTestId('overlay-map-test')).toBeTruthy();
    expect(screen.getByTestId('ov-kind').textContent).toBe('polygons');
    expect(screen.getByTestId('ov-listid').textContent).toBe('demo-list');
    expect(screen.getByTestId('ov-selected').textContent).toBe('42');
    expect(screen.getByTestId('ov-open').textContent).toBe('true');
    // Addition only: the existing assertions keep their text.
    expect(screen.getByTestId('ov-surface').textContent).toBe('overlay');
  });

  it('overlay passes a null selectedLocationId when no table row is selected', () => {
    renderButton(null);
    fireEvent.click(screen.getByTestId('all-locations-map-button'));
    expect(screen.getByTestId('ov-selected').textContent).toBe('null');
  });

  it('closing the overlay unmounts it (open state returns to false)', () => {
    renderButton();
    fireEvent.click(screen.getByTestId('all-locations-map-button'));
    expect(screen.getByTestId('overlay-map-test')).toBeTruthy();
    fireEvent.click(screen.getByText('close-overlay'));
    expect(screen.queryByTestId('overlay-map-test')).toBeNull();
  });

  it('i18n value-lock: actions.viewAllLocations is perusal wording (no export wording)', () => {
    expect(i18n.t('actions.viewAllLocations', { ns: 'map' })).toBe('View all locations');
    // The perusal map button never references the export-wording key. The key itself
    // REMAINS in the catalog (it is still a live consumer in the per-location PDF
    // path, LocationDetailDrawer): the perusal button simply must not use it.
    expect(i18n.t('actions.downloadPdfReport', { ns: 'map' })).not.toBe(
      i18n.t('actions.viewAllLocations', { ns: 'map' }),
    );
    expect(i18n.exists('actions.downloadPdfReport', { ns: 'map' })).toBe(true);
  });
});

describe('AllLocationsMapButton (source-level discriminant witness)', () => {
  it('the wrapper source, read from disk, contains surface="overlay" and no OverlayMapView reference', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/AllLocationsMapButton.tsx'), 'utf-8');
    expect(src).toContain('import MapView from \'./MapView\';');
    expect(src).toContain('surface="overlay"');
    expect(src).not.toContain('OverlayMapView');
  });
});
