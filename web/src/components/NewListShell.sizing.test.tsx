// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import i18n from '../lib/i18n';
import { getSizeReadback, getUploadJobStatus, inspectUpload, submitUpload } from '../api/endpoints';
import { csvProposal, uploadCsv, renderShell, unitLabelOf, chooseEntrySource } from './NewListShell.testSupport';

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

// Buffer-zone reachability regression. #158's contextual Area/Radius entry suppresses the general sizing
// panel, and that panel held the only buffer control. These tests drive the real NewListShell through the
// existing harness; the first two fail on the defect itself.
describe('buffer reachability', () => {
  const sizeProposal = () => csvProposal({ size_entry_enabled: true });

  const expandGeneralSizePanel = () => {
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.expand', { ns: 'lists' })));
  };

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('the buffer is reachable on the point-source size-entry path', async () => {
    // The negative control. It fails on the defect itself: `size-entry` resolves first (so the contextual
    // surface really rendered, not a collateral error) while `size-buffer-toggle` does not exist anywhere
    // in the document.
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);

    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    // The general panel that used to host the buffer is still suppressed.
    expect(screen.queryByTestId('size-section')).toBeNull();

    const toggle = screen.getByTestId('size-buffer-toggle') as HTMLInputElement;
    expect(toggle).toBeTruthy();
    expect(toggle.checked).toBe(false);
    // The toggle lives inside the contextual size row (the host), not detached somewhere else on the page.
    expect(screen.getByTestId('size-entry').contains(toggle)).toBe(true);

    // Operable: enabling it reveals the value + unit controls. The unit is API-published and static because
    // only one buffer unit is offered.
    fireEvent.click(toggle);
    expect((screen.getByTestId('size-buffer-value') as HTMLInputElement).value).toBe('');
    expect(unitLabelOf('size-buffer-unit')).toBe('m');
    const bufferValue = screen.getByTestId('size-buffer-value') as HTMLInputElement;
    expect(bufferValue.getAttribute('min')).toBe('1');
    expect(bufferValue.getAttribute('step')).toBe('1');
  });

  it('a buffer entered on the size-entry path reaches the readback and the submitted spec', async () => {
    // Reachable means effective, not merely rendered: the value entered on the contextual surface must reach
    // the readback endpoint, come back as a visible ring, and be submitted.
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: 111.7, ring_outer_m: 611.7, ring_area_ha: 108.79,
    });
    vi.mocked(submitUpload).mockResolvedValue({
      job_id: 'job-d1', list_id: 'list-d1', state: 'queued',
    } as never);
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'job-d1', state: 'analysing', records_total: 0, records_processed: 0,
      locations_ok: null, locations_error: null, report_ready: false, records: null,
      list_id: 'list-d1', run_id: null, list_status: null, computed: null, total: null,
      code: null, message: null, detail: null,
    } as never);

    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-area'));
    fireEvent.change(screen.getByTestId('size-value'), { target: { value: '3.92' } });
    fireEvent.click(screen.getByTestId('size-buffer-toggle'));
    fireEvent.change(screen.getByTestId('size-buffer-value'), { target: { value: '500' } });
    fireEvent.keyDown(screen.getByTestId('size-buffer-value'), { key: 'Enter' });

    await vi.waitFor(() => expect(vi.mocked(getSizeReadback)).toHaveBeenCalledWith({
      size_value: '3.92',
      size_unit: 'ha',
      buffer_value: '500',
      buffer_unit: 'm',
    }));

    // The ring the backend served is visible on this surface: a control whose output is invisible is not
    // meaningfully reachable.
    const ring = await screen.findByTestId('size-readback-ring');
    expect(ring.textContent).toContain('611.7');
    expect(screen.getByText(i18n.t('upload.size.ringExcludesAoi', { ns: 'lists' }))).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /upload & analyze/i }));
    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalled());
    // arg 3 is the SizingSpec slot (see the override test above).
    expect(vi.mocked(submitUpload).mock.calls[0][3]).toMatchObject({
      buffer_enabled: true, buffer_value: '500', buffer_unit: 'm',
    });
  });

  it('exactly one buffer control exists in either surface', async () => {
    // The one-control-over-one-SizingSpec invariant: the fix must never make both surfaces live at once. Two
    // live controls over one value is exactly what the suppression forbids.
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    const first = renderShell();
    uploadCsv();
    await screen.findByTestId('size-entry');
    expect(screen.getAllByTestId('size-buffer-toggle')).toHaveLength(1);
    first.unmount();

    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({ size_entry_enabled: false }) as never);
    renderShell();
    uploadCsv();
    await screen.findByTestId('field-map-step');
    expect(screen.queryByTestId('size-entry')).toBeNull();
    expandGeneralSizePanel();
    expect(screen.getAllByTestId('size-buffer-toggle')).toHaveLength(1);
  });

  it('the buffer contract uses integer-metre commit and draft semantics', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-area'));
    fireEvent.change(screen.getByTestId('size-value'), { target: { value: '3.92' } });
    expect(screen.queryByTestId('size-blocked-reason')).toBeNull();

    fireEvent.click(screen.getByTestId('size-buffer-toggle'));
    expect(unitLabelOf('size-buffer-unit')).toBe('m');
    const buffer = screen.getByTestId('size-buffer-value') as HTMLInputElement;

    fireEvent.change(buffer, { target: { value: '25' } });
    fireEvent.keyDown(buffer, { key: 'Enter' });
    expect(buffer.value).toBe('25');

    fireEvent.change(buffer, { target: { value: '0.5' } });
    expect(buffer.value).toBe('0.5');
    fireEvent.blur(buffer);
    expect(buffer.value).toBe('25');

    fireEvent.change(buffer, { target: { value: '' } });
    fireEvent.blur(buffer);
    expect(buffer.value).toBe('25');

    expect(screen.queryByTestId('size-blocked-reason')).toBeNull();
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(false);
  });

  it('the general panel buffer behaviour is unchanged by the extraction', async () => {
    // Guards the refactor of the panel's inlined JSX: the mirror path still works.
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({ size_entry_enabled: false }) as never);
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: 111.7, ring_outer_m: 611.7, ring_area_ha: 108.79,
    });

    renderShell();
    uploadCsv();
    await screen.findByTestId('field-map-step');

    expandGeneralSizePanel();
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceManual', { ns: 'lists' })));
    // This panel asks the Area/Radius question the same way the contextual entry does, instead of a flat
    // ha/km/m select that would have collapsed to ha/km anyway.
    fireEvent.click(screen.getByTestId('general-size-kind-area'));
    expect(unitLabelOf('general-size-unit')).toBe('ha');
    fireEvent.change(screen.getByLabelText(i18n.t('upload.size.valueLabel', { ns: 'lists' })), {
      target: { value: '3.92' },
    });

    fireEvent.click(screen.getByTestId('size-buffer-toggle'));
    fireEvent.change(screen.getByTestId('size-buffer-value'), { target: { value: '500' } });
    fireEvent.keyDown(screen.getByTestId('size-buffer-value'), { key: 'Enter' });

    await vi.waitFor(() => expect(vi.mocked(getSizeReadback)).toHaveBeenCalledWith({
      size_value: '3.92',
      size_unit: 'ha',
      buffer_value: '500',
      buffer_unit: 'm',
    }));
    const ring = await screen.findByTestId('size-readback-ring');
    expect(ring.textContent).toContain('611.7');
  });
});

// The general panel is in scope, and the metre readback is preserved. The property is that a unit is
// shown as a static label wherever it is rendered for a kind that has exactly one valid unit. The general
// panel is the surface most easily forgotten, so it is asserted here explicitly.
describe('general sizing panel', () => {
  const expandGeneralSizePanel = () => {
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.expand', { ns: 'lists' })));
  };

  const openGeneralPanel = async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({ size_entry_enabled: false }) as never);
    renderShell();
    uploadCsv();
    await screen.findByTestId('field-map-step');
    expandGeneralSizePanel();
  };

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('general panel source choice renders exactly one step-2 panel at a time', async () => {
    await openGeneralPanel();

    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceManual', { ns: 'lists' })));
    expect(screen.getByTestId('general-size-step-manual')).toBeTruthy();
    expect(screen.queryByTestId('general-size-step-column')).toBeNull();

    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceColumn', { ns: 'lists' })));
    expect(screen.queryByTestId('general-size-step-manual')).toBeNull();
    expect(screen.getByTestId('general-size-step-column')).toBeTruthy();
  });

  it('general panel, radius kind, value 0 -> inline blocked reason, submit gated, no network call', async () => {
    await openGeneralPanel();
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceManual', { ns: 'lists' })));
    fireEvent.click(screen.getByTestId('general-size-kind-radius'));

    const value = screen.getByLabelText(i18n.t('upload.size.valueLabel', { ns: 'lists' })) as HTMLInputElement;
    // The km numeric contract reaches this surface too: min="0" step="any" would let 0 through to the backend
    // 422 instead of refusing it in front of the user.
    expect(value.getAttribute('min')).toBe('0.001');
    expect(value.getAttribute('step')).toBe('0.001');

    fireEvent.change(value, { target: { value: '0' } });
    expect(screen.getByTestId('size-blocked-reason').textContent)
      .toBe(i18n.t('upload.size.valueMustBePositive', { ns: 'lists' }));
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(true);
    expect(vi.mocked(getSizeReadback)).not.toHaveBeenCalled();
  });

  it('the general panel renders a static unit label, never a unit select, and offers no metres', async () => {
    await openGeneralPanel();
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceManual', { ns: 'lists' })));

    // No kind declared yet: no unit is shown and entry is closed (here too).
    expect(screen.queryByTestId('general-size-unit')).toBeNull();
    expect((screen.getByLabelText(i18n.t('upload.size.valueLabel', { ns: 'lists' })) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId('size-blocked-reason').textContent)
      .toBe(i18n.t('upload.size.kindRequired', { ns: 'lists' }));

    fireEvent.click(screen.getByTestId('general-size-kind-area'));
    expect(unitLabelOf('general-size-unit')).toBe('ha');
    fireEvent.click(screen.getByTestId('general-size-kind-radius'));
    expect(unitLabelOf('general-size-unit')).toBe('km');

    // The flat ha/km/m select is gone from this surface for good.
    expect(document.querySelectorAll('option[value="m"]')).toHaveLength(0);
    expect(document.querySelectorAll('option[value="ha"]')).toHaveLength(0);
  });

  it('the column source path also gets the kind + static label (a column of values needs a unit too)', async () => {
    await openGeneralPanel();
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceColumn', { ns: 'lists' })));

    expect(screen.getByTestId('general-size-kind')).toBeTruthy();
    fireEvent.click(screen.getByTestId('general-size-kind-area'));
    expect(unitLabelOf('general-size-unit')).toBe('ha');

    const column = screen.getByTestId('general-size-column') as HTMLSelectElement;
    expect(column.tagName).toBe('SELECT');
    fireEvent.change(column, { target: { value: 'survey_y' } });
    expect(screen.queryByTestId('size-blocked-reason')).toBeNull();
  });

  it('with no proposal/header, general column sizing stays a disabled dropdown (never free text)', () => {
    renderShell();
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.expand', { ns: 'lists' })));
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceColumn', { ns: 'lists' })));
    fireEvent.click(screen.getByTestId('general-size-kind-area'));

    const column = screen.getByTestId('general-size-column') as HTMLSelectElement;
    expect(column.tagName).toBe('SELECT');
    expect(column.disabled).toBe(true);
    expect(column.options[0].textContent).toBe(i18n.t('upload.size.columnUnavailable', { ns: 'lists' }));
    expect(screen.getByText(i18n.t('upload.size.columnHelpUnavailable', { ns: 'lists' }))).toBeTruthy();
    expect(screen.queryByRole('textbox', {
      name: new RegExp(`^${i18n.t('upload.size.columnLabel', { ns: 'lists' })}`),
    })).toBeNull();
  });
});

// Preservation control: the metre readbacks already existed, and the risk is that they get quietly lost
// during a rewrite of the controls that surround them, so this test is green before and after by design:
// it is the guard on an old feature. It asserts the metre equivalents for both a km radius and a km
// buffer, inside the aria-live readback regions, on both surfaces.
describe('metre readback preservation', () => {
  const KM_READBACK = {
    radius_m: 500.0, area_ha: 78.54, ring_inner_m: 500.0, ring_outer_m: 1000.0, ring_area_ha: 235.62,
  };

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('metre readbacks still render for a km radius and a metre buffer on the contextual surface', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({ size_entry_enabled: true }) as never);
    vi.mocked(getSizeReadback).mockResolvedValue(KM_READBACK);

    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-radius'));
    fireEvent.change(screen.getByTestId('size-value'), { target: { value: '0.5' } });
    fireEvent.click(screen.getByTestId('size-buffer-toggle'));
    fireEvent.change(screen.getByTestId('size-buffer-value'), { target: { value: '500' } });
    fireEvent.keyDown(screen.getByTestId('size-buffer-value'), { key: 'Enter' });

    // radius_m.toFixed(1): the metre equivalent of a value the user entered in km.
    const radius = await screen.findByTestId('size-readback-radius');
    expect(radius.textContent).toContain('500.0');
    // ring_inner_m / ring_outer_m: the buffer's metre readback.
    const ring = await screen.findByTestId('size-readback-ring');
    expect(ring.textContent).toContain('500.0');
    expect(ring.textContent).toContain('1,000.0');   // the readback is locale-formatted (en grouping)
    expect(screen.getByTestId('size-readback').getAttribute('aria-live')).toBe('polite');
  });

  it('metre readbacks still render for a km radius and a metre buffer on the general panel', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({ size_entry_enabled: false }) as never);
    vi.mocked(getSizeReadback).mockResolvedValue(KM_READBACK);

    renderShell();
    uploadCsv();
    await screen.findByTestId('field-map-step');
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.expand', { ns: 'lists' })));
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceManual', { ns: 'lists' })));
    fireEvent.click(screen.getByTestId('general-size-kind-radius'));
    fireEvent.change(screen.getByLabelText(i18n.t('upload.size.valueLabel', { ns: 'lists' })), {
      target: { value: '0.5' },
    });
    fireEvent.click(screen.getByTestId('size-buffer-toggle'));
    fireEvent.change(screen.getByTestId('size-buffer-value'), { target: { value: '500' } });
    fireEvent.keyDown(screen.getByTestId('size-buffer-value'), { key: 'Enter' });

    expect((await screen.findByTestId('size-readback-radius')).textContent).toContain('500.0');
    const ring = await screen.findByTestId('size-readback-ring');
    expect(ring.textContent).toContain('1,000.0');   // the readback is locale-formatted (en grouping)
    expect(screen.getByTestId('size-readback').getAttribute('aria-live')).toBe('polite');
  });
});
