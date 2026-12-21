// SPDX-License-Identifier: Apache-2.0

import { vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import i18n from '../lib/i18n';
import type { MapLayer } from '../lib/layerRegistry';
import { memoryConfigurationFolder } from '../test/mapConfigurationServer';

export const baseLayers: MapLayer[] = [
  {
    id: 'pixel-jrc',
    labelKey: 'layer.pixelJrc',
    type: 'pixel-window',
    hue: '#6366f1',
    visible: true,
    z: 12,
    source: { kind: 'api', value: '/api/x' },
    validated: true,
    fillOpacity: 1.0,
  },
  {
    id: 'parcels',
    labelKey: 'layer.parcels',
    type: 'vector',
    hue: '#c6ec6a',
    visible: true,
    z: 20,
    source: { kind: 'api', value: '/api/y' },
    validated: false,
  },
];

const label = (key: string) => i18n.t(key, { ns: 'map' }) as string;
export const saveAsNewButton = () => screen.getByRole('button', { name: label('key.template.saveAsNew') }) as HTMLButtonElement;
export const addButton = () => screen.getByRole('button', { name: label('key.template.add') }) as HTMLButtonElement;
export const fileInput = (container: HTMLElement) =>
  container.querySelector('.map-key-template-file-input') as HTMLInputElement;
/** The name field of the "Save as new" question, prefilled with the current default. */
export const newNameInput = () => screen.getByLabelText(label('key.template.newNameLabel')) as HTMLInputElement;

/**
 * Save the maps as a new configuration through the panel: Save as new, an optional typed name, Save. Resolves with
 * the name and document the panel SENT to the folder (the test's memory folder, test/mapConfigurationServer.ts), once
 * the panel has shown the outcome.
 */
export async function saveNew(name?: string): Promise<{ name: string; doc: any }> {
  const folder = memoryConfigurationFolder();
  const before = folder.calls.length;
  fireEvent.click(await waitFor(() => saveAsNewButton()));
  if (name !== undefined) fireEvent.change(newNameInput(), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: label('key.template.save') }));
  const sent = await waitFor(() => {
    const call = folder.calls.slice(before).find((c) => c.method === 'POST');
    if (!call) throw new Error('the panel has not sent the save');
    return call;
  });
  await waitFor(() => {
    if (screen.queryAllByRole('status').length + screen.queryAllByRole('alert').length === 0) throw new Error('the panel has not shown the outcome');
  });
  return { name: sent.body.name, doc: sent.body.payload };
}

/** Fire a change on the hidden file input with the given JSON text, then flush the async file.text() continuation. */
export async function loadFile(container: HTMLElement, json: string, name = 'mapkey_0001.mpky'): Promise<void> {
  const file = new File([json], name, { type: 'application/json' });
  fireEvent.change(fileInput(container), { target: { files: [file] } });
  await new Promise((resolve) => setTimeout(resolve, 0));
}

export let capturedBlob: Blob | null = null;
export let capturedFilename: string | null = null;
export function stubObjectUrl(): void {
  capturedBlob = null;
  capturedFilename = null;
  vi.stubGlobal('URL', {
    createObjectURL: (blob: Blob) => {
      capturedBlob = blob;
      return 'blob:mapkey-test';
    },
    revokeObjectURL: vi.fn(),
  });
  // Trap the `a.download` assignment so we can assert the ACTUAL dispatched
  // filename, not a re-serialization of what we expect to dispatch.
  const originalCreateElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation((tag: string, options?: ElementCreationOptions) => {
    const el = originalCreateElement(tag, options);
    if (tag.toLowerCase() === 'a') {
      Object.defineProperty(el, 'download', {
        configurable: true,
        get: () => capturedFilename ?? '',
        set: (v: string) => {
          capturedFilename = v;
        },
      });
    }
    return el;
  });
}

/** jsdom Blob lacks .text(); use the universally-supported FileReader. */
export function blobToText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsText(blob);
  });
}

// Catalog helpers used across assertions.
export const toggleName = (layerKey: string) =>
  i18n.t('key.toggleLayer', { ns: 'map', label: i18n.t(layerKey, { ns: 'map' }) });
export const sliderName = (layerKey: string) =>
  i18n.t('key.layerIntensity', { ns: 'map', label: i18n.t(layerKey, { ns: 'map' }) });
