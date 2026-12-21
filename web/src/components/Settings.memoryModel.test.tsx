// SPDX-License-Identifier: Apache-2.0
//
// The memory settings model: host ceiling detected read-only + explicit Override (or entered when the probe
// cannot determine one); editable OS reserve and provisional app minimum; the allocation bounded to ceiling
// minus reserve (blocking) and to the app minimum (a warning only); a real table with headings + an info chip
// per column for the derived rows; the dynamic Max-cells ceiling with values outside the band refused inline;
// live vs restart-bound badges.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

import Settings from './Settings';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta, MemorySettingsResponse } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  // the Credentials panel; a quiet default (no credentials listed)
  getCredentialSettings: vi.fn(async () => ({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [] })),
  deleteStoredCredential: vi.fn(),
  putProviderCredential: vi.fn(),
  putSourceSetting: vi.fn(),
  probeSourceSetting: vi.fn(),
  probeProviderCredential: vi.fn(),
  getMemorySettings: vi.fn(),
  putMemorySettings: vi.fn(),
  // the local-copy panels; quiet defaults so the other tests see the card unchanged
  getFsList: vi.fn(async () => ({ roots: [], dir: null, parent: null, entries: [] })),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(async (cfg_key: string) => ({ cfg_key, method: 'unknown', bytes: null, files: null, billed: false })),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(async () => null),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(async () => ({ checked_at: null, checked: true, datasets: [] })),
  getLocalData: vi.fn(() => Promise.reject(new Error('unmocked getLocalData'))),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
  checkS3Credential: vi.fn(() => Promise.reject(new Error('unmocked checkS3Credential'))),
}));

import { getMemorySettings, getProviderSettings, getSourceSettings, putMemorySettings } from '../api/endpoints';

const META: AppMeta = {
  loss_years: [], driver_keys: [], driver_labels: {}, none_floor_ha: 0, mixed_threshold: 0,
  show_eudr_badge: false, units: {},
};

// A served-backend payload (1.5 GB, shares 0.75/0.25/0), with a 16 GB detected host.
const DETECTED: MemorySettingsResponse = {
  memory_budget_gb: 1.5,
  effective_source: 'runtime_overlay',
  host_limit: { state: 'detected', value_gb: 16, probe: 'cgroup_v2', source_path: '/sys/fs/cgroup/memory.max' },
  cap_vs_host: 'within_limit',
  shares: { analysis_working_set: 0.75, native_render: 0.25, reserve: 0 },
  shares_editable: false,
  analysis_budget_bytes: 1207959552,
  render_budget_bytes: 402653184,
  affordable: 50331648,
  render_bound: 2073394,
  memory_headroom: 2073394,
  max_cells_native: 200000,
  max_cells_native_min: 40000,
  effective_ceiling: 200000,
  max_cells_native_clamped: false,
  ceiling_term: 'max_cells',
  host_ceiling_gb: 16,
  host_ceiling_source: 'detected',
  host_limit_override_gb: null,
  os_reserve_gb: 3,
  os_reserve_source: 'default',
  os_reserve_default_gb: 3,
  app_min_gb: 2,
  app_min_source: 'default',
  app_min_provisional: true,
  allocation_max_gb: 13,
  allocation_below_min: true,
  allocation_exceeds_max: false,
};

const UNKNOWN_HOST: MemorySettingsResponse = {
  ...DETECTED,
  host_limit: { state: 'cannot_determine', value_gb: null, probe: null, source_path: null },
  cap_vs_host: 'unknown',
  host_ceiling_gb: null,
  host_ceiling_source: 'unknown',
  allocation_max_gb: null,
};

const OVERRIDDEN: MemorySettingsResponse = {
  ...DETECTED,
  host_ceiling_gb: 8,
  host_ceiling_source: 'override',
  host_limit_override_gb: 8,
  allocation_max_gb: 5,
};

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const byId = (id: string) => screen.getByTestId(id);
const applyButton = () => screen.getByTestId('memory-apply') as HTMLButtonElement;

const renderWith = (payload: MemorySettingsResponse) => {
  vi.mocked(getMemorySettings).mockResolvedValue(payload as any);
  return render(
    <MetaValueProvider value={{ ...META, memory: payload }}>
      <Settings />
    </MetaValueProvider>,
  );
};

describe('Settings memory model', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
  });

  it('a detected host limit renders READ-ONLY with its probe and path, and an Override button', async () => {
    renderWith(DETECTED);
    const host = (await screen.findByTestId('memory-host-limit')) as HTMLInputElement;
    expect(host.value).toBe('16');
    expect(host.readOnly).toBe(true);
    expect(byId('memory-host-detected').textContent).toContain('cgroup_v2');
    expect(byId('memory-host-detected').textContent).toContain('/sys/fs/cgroup/memory.max');
    expect(byId('memory-host-override').textContent).toBe(t('settings.memoryHostOverride'));
    // the allocation bound reads ceiling - reserve
    expect(byId('memory-allocation-allowed').textContent).toContain('13');
  });

  it('Override unlocks the field; a LOWER value tightens the allocation bound; Use detected reverts; Apply sends host_limit_gb', async () => {
    vi.mocked(putMemorySettings).mockResolvedValue(OVERRIDDEN as any);
    renderWith(DETECTED);
    await screen.findByTestId('memory-host-limit');
    fireEvent.click(byId('memory-host-override'));
    const host = byId('memory-host-limit') as HTMLInputElement;
    expect(host.readOnly).toBe(false);
    expect(byId('memory-host-override').textContent).toBe(t('settings.memoryHostUseDetected'));
    fireEvent.change(host, { target: { value: '8' } });
    expect(byId('memory-host-overridden').textContent).toContain('16');
    expect(byId('memory-host-overridden').textContent).toContain('8');
    expect(byId('memory-allocation-allowed').textContent).toContain('5');
    // an override ABOVE the detected limit is refused inline
    fireEvent.change(host, { target: { value: '20' } });
    expect(screen.getByText(t('settings.memoryHostOverrideTooHigh', { detected: '16' }), { selector: '[role="alert"]' })).toBeTruthy();
    expect(applyButton().disabled).toBe(true);
    fireEvent.change(host, { target: { value: '8' } });
    expect(screen.queryByTestId('memory-blocking')).toBeNull();
    fireEvent.click(applyButton());
    expect(putMemorySettings).toHaveBeenCalledWith({ memory_budget_gb: 1.5, max_cells_native: 200000, host_limit_gb: 8 });
    // Use detected -> the ONE clear operation
    await screen.findByTestId('memory-applied');
    fireEvent.click(byId('memory-host-override'));
    expect((byId('memory-host-limit') as HTMLInputElement).readOnly).toBe(true);
    vi.mocked(putMemorySettings).mockResolvedValue(DETECTED as any);
    fireEvent.click(applyButton());
    expect(putMemorySettings).toHaveBeenLastCalledWith({ memory_budget_gb: 1.5, max_cells_native: 200000, clear_host_limit: true });
  });

  it('when the probe cannot determine a limit the field is EMPTY and editable, the bound reads unknown, and an entered value is sent', async () => {
    vi.mocked(putMemorySettings).mockResolvedValue({ ...UNKNOWN_HOST, host_ceiling_gb: 12, host_ceiling_source: 'entered', host_limit_override_gb: 12, allocation_max_gb: 9 } as any);
    renderWith(UNKNOWN_HOST);
    const host = (await screen.findByTestId('memory-host-limit')) as HTMLInputElement;
    expect(host.value).toBe('');
    expect(host.readOnly).toBe(false);
    expect(screen.getByTestId('memory-host-not-detected')).toBeTruthy();
    expect(screen.queryByTestId('memory-host-override')).toBeNull();
    // the bound is the allocation field's parenthetical (smaller text, after the chip, before the input)
    expect(byId('memory-allocation-allowed').textContent).toBe(`(${t('settings.memoryAllocationUnknownCeiling')})`);
    fireEvent.change(host, { target: { value: '12' } });
    expect(byId('memory-allocation-allowed').textContent).toContain('9');
    fireEvent.click(applyButton());
    expect(putMemorySettings).toHaveBeenCalledWith({ memory_budget_gb: 1.5, max_cells_native: 200000, host_limit_gb: 12 });
  });

  it('the OS reserve is editable with its default rule shown; a reserve at or above the ceiling is refused inline', async () => {
    renderWith(DETECTED);
    const reserve = (await screen.findByTestId('memory-os-reserve')) as HTMLInputElement;
    expect(reserve.value).toBe('3');
    // the default rule is the field's parenthetical (after the label, before the input)
    expect(byId('memory-os-reserve-note').textContent).toContain(t('settings.memoryOsReserveDefault', { value: '3' }));
    fireEvent.change(reserve, { target: { value: '16' } });
    expect(screen.getByText(t('settings.memoryOsReserveTooHigh', { ceiling: '16' }), { selector: '[role="alert"]' })).toBeTruthy();
    expect(applyButton().disabled).toBe(true);
    fireEvent.change(reserve, { target: { value: '4' } });
    expect(screen.queryByTestId('memory-blocking')).toBeNull();
    expect(byId('memory-allocation-allowed').textContent).toContain('12');
  });

  it('the allocation above ceiling minus reserve is BLOCKING (alert, Apply disabled); below the app minimum is a WARNING only (status, Apply enabled)', async () => {
    vi.mocked(putMemorySettings).mockResolvedValue({ ...DETECTED, memory_budget_gb: 1, allocation_below_min: true } as any);
    renderWith(DETECTED);
    const budget = (await screen.findByLabelText(t('settings.memoryParentLabel'))) as HTMLInputElement;
    // the shipped 1.5 GB already sits below the provisional 2.0 GB minimum: a warning, not a block
    expect(screen.getByTestId('memory-warning').getAttribute('role')).toBe('status');
    expect(applyButton().disabled).toBe(false);
    fireEvent.change(budget, { target: { value: '14' } });
    const alert = screen.getByText(t('settings.memoryAllocationExceeds', { max: '13' }), { selector: '[role="alert"]' });
    expect(alert).toBeTruthy();
    expect(applyButton().disabled).toBe(true);
    fireEvent.change(budget, { target: { value: '1' } });
    expect(screen.queryByTestId('memory-blocking')).toBeNull();
    expect(byId('memory-warning').textContent).toContain('2');
    fireEvent.click(applyButton());
    expect(putMemorySettings).toHaveBeenCalledWith({ memory_budget_gb: 1, max_cells_native: 200000 });
  });

  it('the app minimum is READ-ONLY text (provisional while default), placed before the allocation field, never an input, never on the PUT', async () => {
    vi.mocked(putMemorySettings).mockResolvedValue({ ...DETECTED } as any);
    const { container } = renderWith(DETECTED);
    const ro = await screen.findByTestId('memory-app-min-readonly');
    expect(screen.queryByTestId('memory-app-min')).toBeNull(); // no input any more
    expect(ro.querySelector('input')).toBeNull();
    expect(byId('memory-app-min-value').textContent).toBe(t('settings.memoryAppMinReadOnly', { value: '2' }));
    expect(screen.getByTestId('memory-app-min-provisional').textContent).toBe(t('settings.memoryAppMinProvisional'));
    // BEFORE the allocation field in DOM order
    const allocationField = byId('memory-field-allocation');
    expect(ro.compareDocumentPosition(allocationField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // the PUT never carries app_min_gb
    fireEvent.click(applyButton());
    expect(putMemorySettings).toHaveBeenCalledWith({ memory_budget_gb: 1.5, max_cells_native: 200000 });
    expect(container.querySelector('[data-testid="memory-app-min-readonly"]')?.getAttribute('data-source')).toBe('default');
  });

  it('a config-sourced minimum shows its value without the provisional badge and still drives the below-minimum warning', async () => {
    renderWith({ ...DETECTED, app_min_gb: 2.5, app_min_source: 'config', app_min_provisional: false });
    const ro = await screen.findByTestId('memory-app-min-readonly');
    expect(ro.getAttribute('data-source')).toBe('config');
    expect(byId('memory-app-min-value').textContent).toBe(t('settings.memoryAppMinReadOnly', { value: '2.5' }));
    expect(screen.queryByTestId('memory-app-min-provisional')).toBeNull();
    // 1.5 GB allocated < 2.5 GB recommended ⇒ the warning names the config value; Apply stays enabled
    expect(byId('memory-warning').textContent).toContain('2.5');
    expect(applyButton().disabled).toBe(false);
  });

  it('the derived rows render as a TABLE with the four column headings, the live numbers, a chip per column, and the RESTART-BOUND badge', async () => {
    const { container } = renderWith(DETECTED);
    const table = await screen.findByTestId('memory-shares-table');
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent ?? '');
    expect(headers[0]).toContain(t('settings.memoryColPurpose'));
    expect(headers[1]).toContain(t('settings.memoryColShare'));
    expect(headers[2]).toContain(t('settings.memoryColBudget'));
    expect(headers[3]).toContain(t('settings.memoryColCells'));
    expect(table.textContent).toContain('50,331,648');
    expect(table.textContent).toContain('2,073,394');
    expect(table.textContent).toContain('1.125');
    expect(table.querySelector('input')).toBeNull();
    expect(byId('memory-restart-bound').textContent).toBe(t('settings.memoryRestartBound'));
    expect(byId('memory-headroom').textContent).toContain('2,073,394');
    // the cells chip opens a role=note panel carrying the formula with the live numbers substituted
    const chip = byId('memory-chip-cells');
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    const panel = byId('memory-chip-panel-cells');
    expect(panel.getAttribute('role')).toBe('note');
    expect(panel.textContent).toContain('1,207,959,552');
    expect(panel.textContent).toContain('194.2');
    expect(panel.textContent).toContain('2,073,394');
    // every LIVE group carries its badge; no "restart to apply" affordance anywhere.
    // the Map visualizations card is unconditional (the grid store is the only map path), so it contributes a
    // fourth live badge.
    expect(container.querySelectorAll('.settings-badge.is-live').length).toBe(4);
    expect(screen.queryByText(/restart to apply/i)).toBeNull();
  });

  it('Max cells shows the dynamic band (floor to headroom); a value above the headroom or below the floor is REFUSED inline with no PUT', async () => {
    renderWith(DETECTED);
    const maxCells = (await screen.findByLabelText(t('settings.memoryMaxCellsNative'))) as HTMLInputElement;
    expect(byId('memory-max-cells-allowed').textContent).toContain('40,000');
    expect(byId('memory-max-cells-allowed').textContent).toContain('2,073,394');
    fireEvent.change(maxCells, { target: { value: '3000000' } });
    expect(screen.getByText(/memory headroom/i, { selector: '[role="alert"]' }).textContent).toContain('2,073,394');
    expect(applyButton().disabled).toBe(true);
    fireEvent.change(maxCells, { target: { value: '39999' } });
    expect(screen.getByText(/analysis\.grid_max_cells/, { selector: '[role="alert"]' })).toBeTruthy();
    expect(applyButton().disabled).toBe(true);
    fireEvent.change(maxCells, { target: { value: '200000' } });
    expect(screen.queryByTestId('memory-blocking')).toBeNull();
    expect(putMemorySettings).not.toHaveBeenCalled();
  });

  it('the Max cells ceiling follows the TYPED allocation — doubling the allocation admits a value the current headroom refuses', async () => {
    renderWith(DETECTED);
    const maxCells = (await screen.findByLabelText(t('settings.memoryMaxCellsNative'))) as HTMLInputElement;
    const budget = screen.getByLabelText(t('settings.memoryParentLabel')) as HTMLInputElement;
    fireEvent.change(maxCells, { target: { value: '3000000' } });
    expect(applyButton().disabled).toBe(true);
    fireEvent.change(budget, { target: { value: '3' } });
    // headroom at 3 GB ~ 4,146,788 cells (render-bound): the band text moves and the refusal clears
    expect(byId('memory-max-cells-allowed').textContent).toContain('4,146,7');
    expect(screen.queryByTestId('memory-blocking')).toBeNull();
    expect(applyButton().disabled).toBe(false);
  });
});
