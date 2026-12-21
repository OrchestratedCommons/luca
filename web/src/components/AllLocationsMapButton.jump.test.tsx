// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import AllLocationsMapButton from './AllLocationsMapButton';

const seen: { props: any } = { props: null };

vi.mock('./MapView', () => ({
  __esModule: true,
  default: (props: any) => {
    seen.props = props;
    return <button onClick={props.onClose}>close-overlay</button>;
  },
}));

const wrap = (ui: React.ReactElement) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

describe('AllLocationsMapButton: state held by the tab', () => {
  it('open comes from the tab; the button and the close report the change', () => {
    const onOpenChange = vi.fn();
    const { rerender } = wrap(
      <AllLocationsMapButton listId="l" selectedLocationId={null} open={false} onOpenChange={onOpenChange} />,
    );
    expect(screen.queryByText('close-overlay')).toBeNull();
    fireEvent.click(screen.getByTestId('all-locations-map-button'));
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(screen.queryByText('close-overlay')).toBeNull(); // the tab decides

    rerender(
      <I18nextProvider i18n={i18n}>
        <AllLocationsMapButton listId="l" selectedLocationId={null} open onOpenChange={onOpenChange} />
      </I18nextProvider>,
    );
    fireEvent.click(screen.getByText('close-overlay'));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('the jump handlers and the view to restore reach the map unchanged; absent ones are not passed', () => {
    const onOpenLocationMap = vi.fn();
    const onOpenLocationDetails = vi.fn();
    const initialView = { center: [1, 2] as [number, number], zoom: 9 };
    wrap(
      <AllLocationsMapButton
        listId="l"
        selectedLocationId={3}
        open
        onOpenChange={() => {}}
        initialView={initialView}
        onOpenLocationMap={onOpenLocationMap}
        onOpenLocationDetails={onOpenLocationDetails}
      />,
    );
    expect(seen.props.onOpenLocationMap).toBe(onOpenLocationMap);
    expect(seen.props.onOpenLocationDetails).toBe(onOpenLocationDetails);
    expect(seen.props.initialView).toBe(initialView);
  });

  it('with no jump props the map is given none', () => {
    wrap(<AllLocationsMapButton listId="l" selectedLocationId={null} />);
    fireEvent.click(screen.getByTestId('all-locations-map-button'));
    expect('onOpenLocationMap' in seen.props).toBe(false);
    expect('onOpenLocationDetails' in seen.props).toBe(false);
    expect('initialView' in seen.props).toBe(false);
  });
});
