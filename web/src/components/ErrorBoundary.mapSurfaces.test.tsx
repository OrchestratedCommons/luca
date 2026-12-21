// SPDX-License-Identifier: Apache-2.0

// A render error inside a map surface stays inside that surface: the overlay map shows a message with Close, the
// drawer's embedded map shows a message with Retry in the map's place, and nothing around them is blanked.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import i18n from '../lib/i18n';

const crash = { on: true };
vi.mock('./MapView', () => ({
  default: () => {
    if (crash.on) throw new Error('planted map render error');
    return <div data-testid="map-view" />;
  },
}));
vi.mock('./LocationBoundaryMap', () => ({
  default: () => {
    if (crash.on) throw new Error('planted map render error');
    return <div data-testid="boundary-map" />;
  },
}));

import MainMapView from './MainMapView';
import LocationMapSurface from './LocationMapSurface';

// React re-reports a caught render error to the window in development; keep the planted one out of the log.
const swallowPlanted = (e: ErrorEvent) => { if (String(e.error?.message ?? '').startsWith('planted')) e.preventDefault(); };
beforeAll(() => window.addEventListener('error', swallowPlanted));
afterAll(() => window.removeEventListener('error', swallowPlanted));

describe('map surface error boundaries', () => {
  it('the overlay map shows the message and Close; the page beside it still renders', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    crash.on = true;
    const onClose = vi.fn();
    render(<><p>table</p><MainMapView listId="L" location={{ location_id: 1 } as any} isOpen onClose={onClose} /></>);
    expect(screen.getByText('table')).toBeTruthy();
    expect(screen.getByTestId('map-error-fallback').textContent).toContain(i18n.t('state.mapFailedTitle', { ns: 'common' }));
    fireEvent.click(screen.getByText(i18n.t('state.close', { ns: 'common' })));
    expect(onClose).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('the drawer map shows the message in its place, and Retry renders the map again', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    crash.on = true;
    render(<LocationMapSurface {...({ onCaptureRoot: () => {} } as any)} />);
    expect(screen.getByTestId('map-error-fallback')).toBeTruthy();
    crash.on = false;
    fireEvent.click(screen.getByText(i18n.t('state.retry', { ns: 'common' })));
    expect(screen.getByTestId('boundary-map')).toBeTruthy();
    consoleError.mockRestore();
  });
});
