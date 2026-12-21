// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MapKey from './MapKey';
import type { MapLayer } from '../lib/layerRegistry';
import { baseLayers, childClassSequence } from './MapKey.testSupport';

describe('MapKey', () => {
  it('guard remains stable under StrictMode remount and callbacks still fire', () => {
    const onToggle = vi.fn();
    const onOpacityChange = vi.fn();
    const parentMouseDown = vi.fn();

    const view = render(
      <React.StrictMode>
        <div onMouseDown={parentMouseDown}>
          <MapKey
            layers={baseLayers}
            visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
            opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
            onToggle={onToggle}
            onOpacityChange={onOpacityChange}
          />
        </div>
      </React.StrictMode>,
    );

    fireEvent.mouseDown(screen.getByRole('group', { name: 'Map key' }));
    expect(parentMouseDown).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('Toggle Parcel boundaries'));
    expect(onToggle).toHaveBeenCalledWith('parcels');

    view.unmount();

    render(
      <React.StrictMode>
        <div onMouseDown={parentMouseDown}>
          <MapKey
            layers={baseLayers}
            visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
            opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
            onToggle={onToggle}
            onOpacityChange={onOpacityChange}
          />
        </div>
      </React.StrictMode>,
    );

    fireEvent.mouseDown(screen.getByRole('group', { name: 'Map key' }));
    expect(parentMouseDown).not.toHaveBeenCalled();
  });

  it('explicit keyOrder controls vector legend sequence (Parcel → Selection)', () => {
    const layers: MapLayer[] = [
      {
        id: 'selection',
        labelKey: 'layer.selection',
        type: 'vector',
        hue: '#ffd400',
        visible: true,
        z: 40,
        keyOrder: 7,
        source: { kind: 'inline', value: 'selected-row-state' },
        validated: true,
      },
      {
        id: 'parcels',
        labelKey: 'layer.parcels',
        type: 'vector',
        hue: '#c6ec6a',
        visible: true,
        z: 20,
        keyOrder: 5,
        source: { kind: 'api', value: '/api/y' },
        validated: true,
      },
    ];

    const { container } = render(
      <MapKey
        layers={layers}
        visible={{ parcels: true, selection: true }}
        opacity={{}}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    const labels = Array.from(container.querySelectorAll('.map-key-label')).map((el) => el.textContent);
    expect(labels).toEqual(['Parcel boundaries', 'Selection halo']);
  });

  it('uses deterministic mixed-group interleave: keyOrder group before non-keyOrder group', () => {
    const mixed: MapLayer[] = [
      {
        id: 'pixel-sbtn',
        labelKey: 'layer.pixelSbtn',
        type: 'pixel-window',
        hue: '#177e4e',
        visible: true,
        z: 13,
        source: { kind: 'api', value: '/api/x' },
        validated: true,
      },
      {
        id: 'selection',
        labelKey: 'layer.selection',
        type: 'vector',
        hue: '#ffd400',
        visible: true,
        z: 40,
        keyOrder: 7,
        source: { kind: 'inline', value: 'selected-row-state' },
        validated: true,
      },
      {
        id: 'parcels',
        labelKey: 'layer.parcels',
        type: 'vector',
        hue: '#c6ec6a',
        visible: true,
        z: 20,
        keyOrder: 5,
        source: { kind: 'api', value: '/api/y' },
        validated: true,
      },
    ];

    const { container } = render(
      <MapKey
        layers={mixed}
        visible={{ 'pixel-sbtn': true, parcels: true, selection: true }}
        opacity={{}}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    const labels = Array.from(container.querySelectorAll('.map-key-label')).map((el) => el.textContent);
    expect(labels).toEqual(['Parcel boundaries', 'Selection halo', 'SBTN pixel window']);
  });

  it('collapses to pill and expands back via collapse toggle', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    const collapseButton = container.querySelector('.map-key-collapse-btn') as HTMLButtonElement;
    expect(collapseButton).toBeTruthy();
    expect(collapseButton.getAttribute('aria-expanded')).toBe('true');
    expect(collapseButton.textContent).toBe('▾');
    expect(container.querySelector('.map-key-body')).toBeTruthy();

    fireEvent.click(collapseButton);

    expect(collapseButton.getAttribute('aria-expanded')).toBe('false');
    expect(collapseButton.textContent).toBe('›');
    expect(container.querySelector('.map-key')?.classList.contains('map-key--collapsed')).toBe(true);
    expect(container.querySelector('.map-key-body')).toBeNull();

    fireEvent.click(collapseButton);

    expect(collapseButton.getAttribute('aria-expanded')).toBe('true');
    expect(collapseButton.textContent).toBe('▾');
    expect(container.querySelector('.map-key-body')).toBeTruthy();
  });

  it('supports keyboard disclosure toggle (Enter + Space)', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    const collapseButton = container.querySelector('.map-key-collapse-btn') as HTMLButtonElement;
    collapseButton.focus();

    await user.keyboard('{Enter}');
    expect(collapseButton.getAttribute('aria-expanded')).toBe('false');

    await user.type(collapseButton, '{Space}');
    expect(collapseButton.getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps DomEvent propagation guard while key is collapsed to pill', () => {
    const parentMouseDown = vi.fn();
    const parentWheel = vi.fn();
    const { container } = render(
      <div onMouseDown={parentMouseDown} onWheel={parentWheel}>
        <MapKey
          layers={baseLayers}
          visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
          opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
          onToggle={() => {}}
          onOpacityChange={() => {}}
        />
      </div>,
    );

    const collapseButton = container.querySelector('.map-key-collapse-btn') as HTMLButtonElement;
    fireEvent.click(collapseButton);

    const keyRoot = screen.getByRole('group', { name: 'Map key' });
    fireEvent.mouseDown(keyRoot);
    fireEvent.wheel(keyRoot);

    expect(parentMouseDown).not.toHaveBeenCalled();
    expect(parentWheel).not.toHaveBeenCalled();
  });

  it('the label of an unvalidated layer carries no preview mark', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    const alertsRow = Array.from(container.querySelectorAll('.map-key-row')).find((row) =>
      row.querySelector('.map-key-label')?.textContent?.includes('Alerts pixel window'));
    const label = alertsRow?.querySelector('.map-key-label');

    expect(label).toBeTruthy();
    expect(label?.querySelector('.map-key-preview-mark')).toBeNull();
    expect(label?.textContent).toBe('Alerts pixel window');
  });

  it('keeps identical row child-class sequence for starred + unstarred slider rows', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    const rows = Array.from(container.querySelectorAll('.map-key-row'));
    const alertsRow = rows.find((row) => row.querySelector('.map-key-label')?.textContent?.includes('Alerts pixel window'));
    const sbtnRow = rows.find((row) => row.querySelector('.map-key-label')?.textContent?.includes('SBTN pixel window'));

    expect(alertsRow).toBeTruthy();
    expect(sbtnRow).toBeTruthy();

    const expectedSequence = ['map-key-toggle', 'map-key-swatch', 'map-key-label', 'map-key-opacity-row'];
    expect(childClassSequence(alertsRow as Element)).toEqual(expectedSequence);
    expect(childClassSequence(sbtnRow as Element)).toEqual(expectedSequence);
  });
});
