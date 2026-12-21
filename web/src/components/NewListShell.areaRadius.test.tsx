// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import i18n from '../lib/i18n';
import { getSizeReadback, inspectUpload } from '../api/endpoints';
import { nextSizingPatchForKind, shouldConsumeSuggestionMarker } from './NewListShell';
import { csvProposal, uploadCsv, C4_UNITS, shellTree, renderShell, unitLabelOf, chooseEntrySource } from './NewListShell.testSupport';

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

describe('Area/Radius entry', () => {
  const sizeProposal = () => csvProposal({ size_entry_enabled: true });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('test_area_and_radius_are_mutually_exclusive', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    vi.mocked(getSizeReadback).mockResolvedValue({ readback: 'r ≈ 111.7 m' } as never);

    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    const area = screen.getByTestId('size-kind-area') as HTMLInputElement;
    const radius = screen.getByTestId('size-kind-radius') as HTMLInputElement;

    // Nothing is pre-selected. The kind determines the unit, so pre-selecting a kind would default the unit by
    // the back door.
    expect(area.checked).toBe(false);
    expect(radius.checked).toBe(false);
    expect((screen.getByTestId('size-value') as HTMLInputElement).disabled).toBe(true);

    fireEvent.click(area);
    expect(unitLabelOf('size-unit')).toBe('ha');
    expect((screen.getByTestId('size-value') as HTMLInputElement).disabled).toBe(false);

    // Entering an area value then switching to radius must clear the area entry: the two can never both
    // hold a value (XOR).
    fireEvent.change(screen.getByTestId('size-value'), { target: { value: '3.92' } });
    fireEvent.click(radius);

    expect(radius.checked).toBe(true);
    expect(area.checked).toBe(false);
    expect((screen.getByTestId('size-value') as HTMLInputElement).value).toBe('');
    // The unit followed the kind — from the API-published list, and km-only (no metres).
    expect(unitLabelOf('size-unit')).toBe('km');
  });

  it('size-entry source choice renders exactly one step-2 panel at a time', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    expect(screen.queryByTestId('size-step-manual')).toBeNull();
    expect(screen.queryByTestId('size-step-column')).toBeNull();

    chooseEntrySource('manual');
    expect(screen.getByTestId('size-step-manual')).toBeTruthy();
    expect(screen.queryByTestId('size-step-column')).toBeNull();
    expect(screen.getByTestId('size-value')).toBeTruthy();
    expect(screen.queryByTestId('size-column')).toBeNull();

    chooseEntrySource('column');
    expect(screen.queryByTestId('size-step-manual')).toBeNull();
    expect(screen.getByTestId('size-step-column')).toBeTruthy();
    expect(screen.queryByTestId('size-value')).toBeNull();
    expect(screen.getByTestId('size-column')).toBeTruthy();
  });

  it('contextual step-2 controls keep the unit inline in both source panels', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-area'));

    const manualValue = screen.getByTestId('size-value');
    const manualUnit = screen.getByTestId('size-unit');
    expect(manualValue.parentElement).toBe(manualUnit.parentElement);
    expect(manualValue.parentElement?.classList.contains('new-list-size-unit-inline')).toBe(true);

    chooseEntrySource('column');
    fireEvent.click(screen.getByTestId('size-kind-radius'));

    const column = screen.getByTestId('size-column');
    const columnUnit = screen.getByTestId('size-unit');
    expect(column.parentElement).toBe(columnUnit.parentElement);
    expect(column.parentElement?.classList.contains('new-list-size-unit-inline')).toBe(true);
    expect(screen.queryByText(i18n.t('upload.size.unitLabel', { ns: 'lists' }))).toBeNull();
  });

  it('hydrates suggested size unit after delayed meta arrival, keeping submit unbricked', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({
      size_entry_enabled: true,
      size_suggestion: { column: 'survey_y', kind: 'area' },
    }) as never);

    const view = renderShell(null);
    uploadCsv();

    await screen.findByTestId('size-entry');
    // size-entry renders from `proposal`; the suggestion is applied one commit later by an effect.
    await vi.waitFor(() => {
      expect((screen.getByTestId('size-source-column') as HTMLInputElement).checked).toBe(true);
      expect((screen.getByTestId('size-column') as HTMLSelectElement).value).toBe('survey_y');
      expect(screen.queryByTestId('size-unit')).toBeNull();
      expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(true);
    });

    view.rerender(shellTree(C4_UNITS));

    await vi.waitFor(() => expect(unitLabelOf('size-unit')).toBe('ha'));
    expect((screen.getByTestId('size-column') as HTMLSelectElement).value).toBe('survey_y');
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(false);
  });

  it('invalidates a column selection when switching size kind', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('column');
    fireEvent.click(screen.getByTestId('size-kind-radius'));
    fireEvent.change(screen.getByTestId('size-column'), { target: { value: 'survey_y' } });

    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(false);

    fireEvent.click(screen.getByTestId('size-kind-area'));

    expect((screen.getByTestId('size-column') as HTMLSelectElement).value).toBe('');
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(true);
  });

  it('keeps manual user entry when suggestion becomes visible later', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({
      header: ['Plot', 'Lat', 'Long', 'geom_wkt', 'survey_y', 'survey_x'],
      targets: [
        {
          target: 'latitude', column: 'Lat', method: 'exact', sample_values: ['1.0', '2.0'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'longitude', column: 'Long', method: 'exact', sample_values: ['10.0', '20.0'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'geometry', column: 'geom_wkt', method: 'exact', sample_values: ['POINT (10 1)'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'location_name', column: null, method: 'none', sample_values: [],
          suggested_column: 'Plot', required: false, group: null,
        },
      ],
      sample_rows: [
        ['A', '1.0', '10.0', 'POINT (10 1)', '5.5', '50.5'],
        ['B', '2.0', '20.0', 'POINT (20 2)', '6.5', '60.5'],
      ],
      geometry_source: 'wkt',
      size_entry_enabled: true,
      size_suggestion: { column: 'survey_y', kind: 'area' },
    }) as never);

    // This flow legitimately exercises the single-column geometry mapping select (wkt -> point transition),
    // so it opts back into the (hidden-by-default) option.
    renderShell(C4_UNITS, true);
    uploadCsv();

    await screen.findByTestId('field-map-step');
    expect(screen.queryByTestId('size-entry')).toBeNull();

    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.expand', { ns: 'lists' })));
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceManual', { ns: 'lists' })));
    fireEvent.click(screen.getByTestId('general-size-kind-area'));
    fireEvent.change(screen.getByLabelText(i18n.t('upload.size.valueLabel', { ns: 'lists' })), {
      target: { value: '3.92' },
    });

    fireEvent.click(screen.getByTestId('field-map-advanced'));
    fireEvent.change(
      screen.getByLabelText(
        i18n.t('upload.fieldMap.selectAriaLabel', {
          ns: 'lists',
          field: i18n.t('upload.fieldMap.target.latitude', { ns: 'lists' }),
        }),
      ),
      { target: { value: 'survey_y' } },
    );
    fireEvent.change(
      screen.getByLabelText(
        i18n.t('upload.fieldMap.selectAriaLabel', {
          ns: 'lists',
          field: i18n.t('upload.fieldMap.target.longitude', { ns: 'lists' }),
        }),
      ),
      { target: { value: 'Long' } },
    );

    await screen.findByTestId('size-entry');
    expect((screen.getByTestId('size-source-manual') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId('size-value') as HTMLInputElement).value).toBe('3.92');
  });

  it('does not consume the size suggestion marker until units are known', () => {
    expect(shouldConsumeSuggestionMarker([])).toBe(false);
    expect(shouldConsumeSuggestionMarker(['ha'])).toBe(true);
  });

  it('clears stale value/column on kind change even when source is none', () => {
    const patch = nextSizingPatchForKind(
      { size_source: 'none', size_value: '3.92', size_column: 'survey_y' },
      ['ha'],
    );
    expect(patch).toEqual({ size_value: '', size_column: '', size_unit: 'ha' });
  });

  it('renders radius in km and buffer in m from API-published units, with no hardcoded list', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-radius'));
    fireEvent.click(screen.getByTestId('size-buffer-toggle'));

    expect(unitLabelOf('size-unit')).toBe('km');
    expect(unitLabelOf('size-buffer-unit')).toBe('m');
    expect(screen.getByText(/meters \(m\)/i)).toBeTruthy();

    // Source state: the old frontend hardcoded unit-list owner is gone.
    const source = readFileSync(join(process.cwd(), 'src/components/NewListShell.tsx'), 'utf-8');
    expect(source).not.toContain('SIZE_UNITS');
    expect(source).not.toMatch(/<option value="(ha|km|m)"/);
  });

  it('renders the sizing controls DISABLED when meta is unavailable — never a baked-in fallback', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    renderShell(null);
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    expect(screen.getByTestId('size-units-unavailable')).toBeTruthy();
    expect((screen.getByTestId('size-kind-area') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('size-value') as HTMLInputElement).disabled).toBe(true);
    // No unit control at all — the frontend has no list to fall back to, by design.
    expect(screen.queryByTestId('size-unit')).toBeNull();
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(true);
  });

  it('rejects a km value below the 0.001 minimum inline, with no network call', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-radius'));

    const value = screen.getByTestId('size-value') as HTMLInputElement;
    expect(value.getAttribute('min')).toBe('0.001');
    expect(value.getAttribute('step')).toBe('0.001');

    fireEvent.change(value, { target: { value: '0.0004' } });
    expect(screen.getByTestId('size-blocked-reason').textContent)
      .toBe(i18n.t('upload.size.valueBelowMinimum', { ns: 'lists', min: '0.001', unit: i18n.t('upload.size.unit.km', { ns: 'lists' }) }));
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(true);
    expect(vi.mocked(getSizeReadback)).not.toHaveBeenCalled();

    // 0.001 km (= 1 m) is the finest accepted value, not an off-by-one rejection.
    fireEvent.change(value, { target: { value: '0.001' } });
    expect(screen.queryByTestId('size-blocked-reason')).toBeNull();
  });

  it('rejects 0 inline on the ha input too, rather than leaving it to the backend 422', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-area'));

    const value = screen.getByTestId('size-value') as HTMLInputElement;
    expect(value.getAttribute('step')).toBe('any');   // ha keeps the loose step

    fireEvent.change(value, { target: { value: '0' } });
    expect(screen.getByTestId('size-blocked-reason').textContent)
      .toBe(i18n.t('upload.size.valueMustBePositive', { ns: 'lists' }));
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(true);
    expect(vi.mocked(getSizeReadback)).not.toHaveBeenCalled();
  });

  /**
   * A size value is never presented or enterable unit-ambiguously.
   *
   * This restates a mechanism check ("the unit select has no pre-selected option") as the property the
   * mechanism existed to serve. With one unit per kind, a select the user operates to pick the only possible
   * answer protects nothing. The property is strictly stronger than the mechanism, because it also forbids
   * the enabled-input-with-empty-select state the mechanism permitted: it fails on a build where the contextual
   * entry enables the value input while the unit select still shows its empty placeholder.
   *
   * Not in scope here: the backend rejection contract (a size without a unit is refused) is untouched; a
   * static determined-unit label still sends a unit, so nothing changes about what reaches the API.
   */
  it('test_value_is_never_enterable_unit_ambiguously', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');

    // Before a kind is declared there is no governing unit, so entry is closed and Continue is blocked with
    // the kind-not-chosen reason (the kind is the only thing left for the user to declare).
    expect(screen.queryByTestId('size-unit')).toBeNull();
    expect(screen.queryByTestId('size-value')).toBeNull();
    expect(screen.getByTestId('size-blocked-reason').textContent)
      .toBe(i18n.t('upload.size.kindRequired', { ns: 'lists' }));
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(true);

    // Once the user chooses manual source, the value input appears but stays closed until the kind is declared.
    chooseEntrySource('manual');
    expect((screen.getByTestId('size-value') as HTMLInputElement).disabled).toBe(true);

    // The instant entry opens, the governing unit is explicit and visible beside it. There is no ordering of
    // user actions that reaches an enabled input with no unit.
    fireEvent.click(screen.getByTestId('size-kind-area'));
    const value = screen.getByTestId('size-value') as HTMLInputElement;
    expect(value.disabled).toBe(false);
    const unit = screen.getByTestId('size-unit');
    expect(unit.textContent).toBe(i18n.t('upload.size.unit.ha', { ns: 'lists' }));
    expect(unit.getAttribute('data-unit')).toBe('ha');
    // Visible beside the value, not somewhere else on the page (a unit rendered far from the number it
    // governs is ambiguity wearing a label).
    expect(value.parentElement?.contains(unit)).toBe(true);

    fireEvent.change(value, { target: { value: '3.92' } });
    expect(screen.queryByTestId('size-blocked-reason')).toBeNull();
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(false);
  });

  it('a kind whose published list holds more than one unit falls back to a select', async () => {
    // Expansion-readiness is data-driven, not a second hardcode: the same component renders a static label
    // for a single-member list and a no-pre-selected-option select when the API ever publishes a real choice.
    // Without this, the first time a unit is added back would trade one hardcode for another.
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    renderShell({ area: ['ha', 'm2'], radius: ['km'], buffer: ['km'] });
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-area'));

    const unit = screen.getByTestId('size-unit') as HTMLSelectElement;
    expect(unit.tagName).toBe('SELECT');
    expect(Array.from(unit.options).map((o) => o.value)).toEqual(['', 'ha', 'm2']);
    expect(unit.value).toBe('');
    expect(Array.from(unit.options).some((o) => o.defaultSelected)).toBe(false);

    // With a real choice to make, the unit can be missing again, and the missing-unit guard is correct in
    // exactly that case.
    fireEvent.change(screen.getByTestId('size-value'), { target: { value: '3.92' } });
    expect(screen.getByTestId('size-blocked-reason').textContent)
      .toBe(i18n.t('upload.size.unitRequired', { ns: 'lists' }));

    fireEvent.change(unit, { target: { value: 'ha' } });
    expect(screen.queryByTestId('size-blocked-reason')).toBeNull();

    // The radius kind, still single-membered, still renders a static label.
    fireEvent.click(screen.getByTestId('size-kind-radius'));
    expect(unitLabelOf('size-unit')).toBe('km');
  });

  it('test_readback_is_absent_when_size_endpoint_unavailable', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    vi.mocked(getSizeReadback).mockRejectedValue(new Error('404'));

    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-area'));
    fireEvent.change(screen.getByTestId('size-value'), { target: { value: '3.92' } });

    await vi.waitFor(() => expect(vi.mocked(getSizeReadback)).toHaveBeenCalled());
    // Empty — never a locally computed number. The FE does not own the formula.
    await vi.waitFor(() => expect(screen.getByTestId('size-readback').textContent).toBe(''));
    expect(screen.getByTestId('size-readback').getAttribute('aria-live')).toBe('polite');
  });

  it('renders the readback the backend returned, verbatim', async () => {
    // The endpoint serves {radius_m, area_ha, ...}, not a pre-formatted string. The number shown is the
    // served number, and the frontend computes nothing.
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: null, ring_outer_m: null, ring_area_ha: null,
    });

    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-area'));
    fireEvent.change(screen.getByTestId('size-value'), { target: { value: '3.92' } });

    const radius = await screen.findByTestId('size-readback-radius');
    expect(radius.textContent).toContain('111.7');
    expect(vi.mocked(getSizeReadback)).toHaveBeenCalledWith({
      size_value: '3.92',
      size_unit: 'ha',
      buffer_value: undefined,
      buffer_unit: undefined,
    });
  });

  it('shows the circle readback before buffer controls and the ring readback after them', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(sizeProposal() as never);
    vi.mocked(getSizeReadback).mockImplementation(async (params) => {
      const hasBuffer = Boolean(params.buffer_value && params.buffer_unit);
      return {
        radius_m: 154.5,
        area_ha: 7.5,
        ring_inner_m: hasBuffer ? 154.5 : null,
        ring_outer_m: hasBuffer ? 204.5 : null,
        ring_area_ha: hasBuffer ? 54.19 : null,
      };
    });

    renderShell();
    uploadCsv();

    await screen.findByTestId('size-entry');
    chooseEntrySource('manual');
    fireEvent.click(screen.getByTestId('size-kind-area'));
    fireEvent.change(screen.getByTestId('size-value'), { target: { value: '7.5' } });
    fireEvent.click(screen.getByTestId('size-buffer-toggle'));
    fireEvent.change(screen.getByTestId('size-buffer-value'), { target: { value: '50' } });
    fireEvent.keyDown(screen.getByTestId('size-buffer-value'), { key: 'Enter' });

    await screen.findByTestId('size-readback-ring');

    const sizeEntry = screen.getByTestId('size-entry');
    const order = Array.from(sizeEntry.querySelectorAll(
      '[data-testid="size-readback-radius"], [data-testid="size-buffer-toggle"], [data-testid="size-readback-ring"]',
    )).map((node) => node.getAttribute('data-testid'));

    expect(order).toEqual(['size-readback-radius', 'size-buffer-toggle', 'size-readback-ring']);
  });

  it('size entry stays DARK when the server reports the kill-switch off', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({ size_entry_enabled: false }) as never);
    renderShell();
    uploadCsv();

    await screen.findByTestId('field-map-step');
    expect(screen.queryByTestId('size-entry')).toBeNull();
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(false);
  });
});
