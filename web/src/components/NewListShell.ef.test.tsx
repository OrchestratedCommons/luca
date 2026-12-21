// SPDX-License-Identifier: Apache-2.0
//
// The emissions factors opt-in on the upload: the checkbox, the yield and commodity mapping targets rendered from
// the backend proposal, and the submit block while the yield is unmapped.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import fixture from './fixtures/synthetic5.ef.json';

vi.mock('../api/endpoints', () => ({
  getDatasetProfiles: vi.fn(() => Promise.resolve(null)),
  getUploadReadiness: vi.fn(() => Promise.resolve({ ready: true, code: null, dataset: null })),
  commitUpload: vi.fn(),
  discardUpload: vi.fn(),
  getLists: vi.fn(),
  getSizeReadback: vi.fn(),
  getUploadJobStatus: vi.fn(),
  haltUpload: vi.fn(),
  inspectUpload: vi.fn(),
  isUploadError: (value: unknown) => (
    typeof value === 'object' && value !== null && 'status' in value && 'code' in value && 'message' in value
  ),
  submitUpload: vi.fn(),
}));

import { getUploadJobStatus, inspectUpload, submitUpload } from '../api/endpoints';
import NewListShell from './NewListShell';

const lists = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, { ns: 'lists', ...opts });

const renderShell = () => render(
  <MetaValueProvider value={{
    loss_years: [2024, 2025],
    driver_keys: [],
    driver_labels: {},
    none_floor_ha: 0.01,
    mixed_threshold: 0.5,
    show_eudr_badge: false,
    units: { area: ['ha'], radius: ['km'], buffer: ['km'] },
  }}>
    <MemoryRouter>
      <NewListShell />
    </MemoryRouter>
  </MetaValueProvider>,
);

const pickFile = () => {
  fireEvent.change(
    screen.getByLabelText(lists('upload.fieldFileAriaLabel')),
    { target: { files: [new File(['{}'], 'plots.geojson', { type: 'application/geo+json' })] } },
  );
};

const submitButton = () => screen.getByRole('button', { name: lists('upload.uploadAndAnalyse') }) as HTMLButtonElement;
const checkbox = () => screen.getByRole('checkbox', { name: /Emissions factors \(direct land-use change\)/ });

describe('NewListShell emissions factors opt-in', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    void i18n.changeLanguage('en');
    vi.mocked(inspectUpload).mockResolvedValue(fixture.proposal as never);
    vi.mocked(submitUpload).mockResolvedValue({ job_id: 'job-1', list_id: 'list-1', state: 'queued' } as never);
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'job-1', state: 'analysing', records_total: 0, records_processed: 0, locations_ok: null,
      locations_error: null, report_ready: false, records: null, list_id: 'list-1', run_id: null,
      list_status: null, computed: null, total: null, code: null, message: null, detail: null,
    } as never);
  });

  it('is off by default, with help text and the billing note once ticked', async () => {
    renderShell();
    const box = checkbox() as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.queryByText(/billed to your AWS account/)).toBeNull();
    fireEvent.click(box);
    expect(screen.getByText(/Needs a yield \(kg\/ha\) for each location/)).toBeTruthy();
    expect(screen.getByText('Reading the emissions datasets from WRI online is billed to your AWS account.')).toBeTruthy();
    expect(screen.getByText('Custom values may not be eligible for commodity-specific reports in the future.')).toBeTruthy();
  });

  it('suggests the recognised commodity names and still accepts a custom value', () => {
    const { container } = renderShell();
    fireEvent.click(checkbox());
    const options = Array.from(container.querySelectorAll('#new-list-commodity-names option')).map((o) => o.getAttribute('value'));
    expect(options).toEqual([
      'Cocoa', 'Coffee', 'Palm Oil', 'Rubber', 'Soy', 'Sugar Cane', 'Cattle', 'Pulp and Paper', 'Other', 'Multiple', 'Unknown',
    ]);
    const input = container.querySelector('input[list="new-list-commodity-names"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Quinoa' } });
    expect(input.value).toBe('Quinoa');
  });

  it('renders the yield and commodity targets from the proposal, with the detected years', async () => {
    renderShell();
    pickFile();
    await screen.findByTestId('field-map-step');
    expect(screen.queryByTestId('field-map-row-crop_yield')).toBeNull();
    fireEvent.click(checkbox());
    const yieldRow = await screen.findByTestId('field-map-row-crop_yield');
    expect(within(yieldRow).getByText('Crop yield (kg/ha)')).toBeTruthy();
    expect((within(yieldRow).getByRole('combobox') as HTMLSelectElement).value).toBe('yield');
    fireEvent.click(screen.getByTestId('field-map-optional-toggle'));
    expect(within(screen.getByTestId('field-map-row-commodity')).getByText('Commodity (per location)')).toBeTruthy();
    expect(screen.queryByTestId('field-map-yield-years')).toBeNull();     // a plain `yield` column names no years
  });

  it('shows the detected years for dated yield columns', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(fixture.proposalDated as never);
    renderShell();
    pickFile();
    await screen.findByTestId('field-map-step');
    fireEvent.click(checkbox());
    const yieldRow = await screen.findByTestId('field-map-row-crop_yield');
    expect((within(yieldRow).getByRole('combobox') as HTMLSelectElement).value).toBe('yield_2025');
    expect(screen.getByTestId('field-map-yield-years').textContent).toContain('2024, 2025');
  });

  it('sends the opt-in and the yield mapping in the same request', async () => {
    renderShell();
    pickFile();
    await screen.findByTestId('field-map-step');
    fireEvent.click(checkbox());
    await screen.findByTestId('field-map-row-crop_yield');
    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(submitUpload).toHaveBeenCalledTimes(1));
    const call = vi.mocked(submitUpload).mock.calls[0];
    expect(call[4]).toMatchObject({ crop_yield: 'yield', commodity: 'commodity' });
    expect(call[7]).toBe(true);
  });

  it('sends neither the opt-in nor the yield targets when the box is not ticked', async () => {
    renderShell();
    pickFile();
    await screen.findByTestId('field-map-step');
    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(submitUpload).toHaveBeenCalledTimes(1));
    const call = vi.mocked(submitUpload).mock.calls[0];
    expect(call[4]).not.toHaveProperty('crop_yield');
    expect(call[4]).not.toHaveProperty('commodity');
    expect(call[7]).toBeFalsy();
  });

  it('blocks the submit while the box is ticked and the yield is unmapped, and not when it is unticked', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(fixture.proposalNoYield as never);
    renderShell();
    pickFile();
    await screen.findByTestId('field-map-step');
    expect(submitButton().disabled).toBe(false);
    fireEvent.click(checkbox());
    await screen.findByTestId('field-map-row-crop_yield');
    expect(submitButton().disabled).toBe(true);
    fireEvent.change(
      within(screen.getByTestId('field-map-row-crop_yield')).getByRole('combobox'),
      { target: { value: 'yield' } },
    );
    expect(submitButton().disabled).toBe(false);
    fireEvent.change(
      within(screen.getByTestId('field-map-row-crop_yield')).getByRole('combobox'),
      { target: { value: '' } },
    );
    expect(submitButton().disabled).toBe(true);
    fireEvent.click(checkbox());
    expect(submitButton().disabled).toBe(false);
  });

  const fillManualPoint = () => {
    fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'Acme Plot' } });
    fireEvent.click(screen.getByTestId('manual-geometry-point'));
    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('manual-lon'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('manual-size-kind-area'));
    fireEvent.change(screen.getByTestId('manual-size-value'), { target: { value: '5' } });
  };

  it('never sends the opt-in from the manual block, and the box is unticked on returning to upload', async () => {
    renderShell();
    pickFile();
    await screen.findByTestId('field-map-step');
    fireEvent.click(checkbox());
    fireEvent.click(screen.getByTestId('add-mode-manual'));
    fillManualPoint();
    fireEvent.click(screen.getByRole('button', { name: lists('upload.manual.submit') }));
    await vi.waitFor(() => expect(submitUpload).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitUpload).mock.calls[0][7]).toBeFalsy();
  });

  it('unticks the box after a round trip through the manual block', async () => {
    renderShell();
    pickFile();
    await screen.findByTestId('field-map-step');
    fireEvent.click(checkbox());
    expect((checkbox() as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId('add-mode-manual'));
    fireEvent.click(screen.getByTestId('add-mode-upload'));
    expect((checkbox() as HTMLInputElement).checked).toBe(false);
  });
});
