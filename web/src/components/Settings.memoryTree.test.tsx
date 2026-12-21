// SPDX-License-Identifier: Apache-2.0
//
// Settings page memory tree: the null-meta unavailable state, shares shown as read-only text, the editable
// fields and their bounds, the clamped ceiling, and saving from the PUT response.

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import Settings from './Settings';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import { META, MEMORY_PAYLOAD, MEMORY_CLAMPED } from './Settings.testSupport';
import type { MemorySettingsResponse } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  // The Credentials panel: a quiet default (no credentials listed)
  getCredentialSettings: vi.fn(async () => ({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [] })),
  deleteStoredCredential: vi.fn(),
  putProviderCredential: vi.fn(),
  putSourceSetting: vi.fn(),
  probeSourceSetting: vi.fn(),
  probeProviderCredential: vi.fn(),
  getMemorySettings: vi.fn(async () => undefined),
  putMemorySettings: vi.fn(),
  // The local-copy panels: quiet defaults so tests that ignore them see the card unchanged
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

import {
  getMemorySettings,
  getProviderSettings,
  putMemorySettings,
} from '../api/endpoints';


// ── the memory settings tree ───────────────────
describe('Settings memory tree', () => {
  const memorySectionText = (container: HTMLElement): string =>
    container.querySelector('.settings-memory')?.textContent ?? '';

  it('null meta renders the memory section DISABLED — no input control, no derived number, no restart-to-apply', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    const { container } = render(
      <MetaValueProvider value={null}>
        <Settings />
      </MetaValueProvider>,
    );

    expect(await screen.findByText(i18n.t('settings.memoryTitle', { ns: 'common' }))).toBeTruthy();
    // The null-meta section shows the unavailable note and NOTHING else.
    const text = memorySectionText(container);
    expect(text).toContain(i18n.t('settings.memoryUnavailable', { ns: 'common' }));
    // NO derived number is rendered at all — not a zero, not a placeholder digit.
    expect(text).not.toMatch(/\d/);
    // No input controls for the memory tree.
    expect(screen.queryByLabelText(i18n.t('settings.memoryParentLabel', { ns: 'common' }))).toBeNull();
    expect(screen.queryByLabelText(i18n.t('settings.memoryMaxCellsNative', { ns: 'common' }))).toBeNull();
    // No "restart to apply" string anywhere in the panel.
    expect(screen.queryByText(/restart to apply/i)).toBeNull();
    expect(screen.queryByText(/pending/i)).toBeNull();
  });

  it('shares render READ-ONLY DERIVED — no input control, no pending value, no restart-to-apply; shares_editable is read', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    const { container } = render(
      <MetaValueProvider value={{ ...META, memory: MEMORY_PAYLOAD }}>
        <Settings />
      </MetaValueProvider>,
    );

    await screen.findByText(i18n.t('settings.memoryTitle', { ns: 'common' }));
    // The shares_editable CONSTANT is read and DENIES editability — a share
    // rendered with an input control would be a defect even if the PUT refused it.
    expect(container.querySelector('[data-shares-editable]')?.getAttribute('data-shares-editable')).toBe('false');
    // The three shares render as VALUE TEXT, never as inputs: the inputs in the memory card are the
    // four EDITABLE fields (host limit, OS reserve, allocation, max cells; the recommended app minimum is
    // read-only text) — and the shares table contains none of them.
    const card = container.querySelector('.settings-memory-card');
    const inputs = card?.querySelectorAll('input') ?? [];
    expect(inputs).toHaveLength(4);
    expect(container.querySelector('[data-testid="memory-shares-table"] input')).toBeNull();
    // The share names render as text rows with their derived cell counts.
    expect(screen.getByText(i18n.t('settings.memoryShareAnalysis', { ns: 'common' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('settings.memoryShareNative', { ns: 'common' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('settings.memoryShareReserve', { ns: 'common' }))).toBeTruthy();
    expect(memorySectionText(container)).toContain('50,331,648');
    expect(memorySectionText(container)).toContain('2,073,394');
    // Positive control — the static helper text IS present (proves the assertion can see
    // panel text at all), and it is NOT a pending affordance.
    expect(screen.getByText(i18n.t('settings.memorySharesHelper', { ns: 'common' }))).toBeTruthy();
    // The forbidden "restart to apply" affordance string is absent everywhere.
    expect(screen.queryByText(/restart to apply/i)).toBeNull();
    expect(screen.queryByText(/pending/i)).toBeNull();
  });

  it('clamp disclosure renders when max_cells_native_clamped is TRUE (configured 5,000,000 > headroom 2,073,394)', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    const { container } = render(
      <MetaValueProvider value={{ ...META, memory: MEMORY_CLAMPED }}>
        <Settings />
      </MetaValueProvider>,
    );

    await screen.findByText(i18n.t('settings.memoryTitle', { ns: 'common' }));
    const row = container.querySelector('[data-memory-clamp-disclosure="true"]');
    expect(row).toBeTruthy();
    // The row shows the CONFIGURED value, the EFFECTIVE CEILING and the binding term.
    expect(row?.textContent).toContain('5,000,000');
    expect(row?.textContent).toContain('2,073,394');
    expect(row?.textContent).toContain('native render share');
  });

  it('clamp disclosure is SUPPRESSED when max_cells_native_clamped is FALSE (configured 200,000 < headroom)', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    const { container } = render(
      <MetaValueProvider value={{ ...META, memory: MEMORY_PAYLOAD }}>
        <Settings />
      </MetaValueProvider>,
    );

    await screen.findByText(i18n.t('settings.memoryTitle', { ns: 'common' }));
    expect(container.querySelector('[data-memory-clamp-disclosure="true"]')).toBeNull();
    expect(memorySectionText(container)).not.toContain('configured — limited to');
  });

  it('a sub-floor value is REFUSED INLINE naming analysis.grid_max_cells — Apply is disabled and no PUT is made', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    const { container } = render(
      <MetaValueProvider value={{ ...META, memory: MEMORY_PAYLOAD }}>
        <Settings />
      </MetaValueProvider>,
    );

    const maxCells = (await screen.findByLabelText(
      i18n.t('settings.memoryMaxCellsNative', { ns: 'common' }),
    )) as HTMLInputElement;
    fireEvent.change(maxCells, { target: { value: '100' } });

    // The inline refusal names grid_max_cells — the control that actually relieves it — with role=alert.
    const alert = await screen.findByText(/analysis\.grid_max_cells/, { selector: '[role="alert"]' });
    expect(alert).toBeTruthy();
    const apply = screen.getByRole('button', { name: i18n.t('settings.memoryApply', { ns: 'common' }) }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(apply);
    expect(putMemorySettings).not.toHaveBeenCalled();
    // NOT a generic "failed to apply" fallback.
    expect(screen.queryByText(i18n.t('settings.memoryApplyFailed', { ns: 'common' }))).toBeNull();
    expect(memorySectionText(container)).not.toMatch(/invalid value/i);
  });

  it('an over-headroom value is REFUSED INLINE naming the headroom — no PUT, no clamp', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    render(
      <MetaValueProvider value={{ ...META, memory: MEMORY_PAYLOAD }}>
        <Settings />
      </MetaValueProvider>,
    );

    const maxCells = (await screen.findByLabelText(
      i18n.t('settings.memoryMaxCellsNative', { ns: 'common' }),
    )) as HTMLInputElement;
    fireEvent.change(maxCells, { target: { value: '5000000' } });

    const alert = await screen.findByText(/memory headroom/i, { selector: '[role="alert"]' });
    expect(alert.textContent).toContain('2,073,394');
    const apply = screen.getByRole('button', { name: i18n.t('settings.memoryApply', { ns: 'common' }) }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(apply);
    expect(putMemorySettings).not.toHaveBeenCalled();
  });

  it('a server 422 on an in-band value surfaces VERBATIM (never a generic validation error)', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(putMemorySettings).mockRejectedValue(
      new Error('memory_budget_gb exceeds the host limit minus the OS reserve (max 5 GB = 8 - 3)'),
    );
    render(
      <MetaValueProvider value={{ ...META, memory: MEMORY_PAYLOAD }}>
        <Settings />
      </MetaValueProvider>,
    );
    const budget = (await screen.findByLabelText(i18n.t('settings.memoryParentLabel', { ns: 'common' }))) as HTMLInputElement;
    fireEvent.change(budget, { target: { value: '4.5' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings.memoryApply', { ns: 'common' }) }));
    expect(await screen.findByText(/host limit minus the OS reserve \(max 5 GB = 8 - 3\)/)).toBeTruthy();
    expect(putMemorySettings).toHaveBeenCalledWith({ memory_budget_gb: 4.5, max_cells_native: 200000 });
    expect(screen.queryByText(i18n.t('settings.memoryApplyFailed', { ns: 'common' }))).toBeNull();
  });

  it('a PUT that SUCCEEDS returns the fresh payload — a failing follow-up GET never surfaces an error', async () => {
    // saveMemory consumes the PUT response as the fresh state; the second round-trip
    // (getMemorySettings) is only a fallback for a body-less PUT. A PUT that worked must
    // never land in catch because a GET failed and tell the user it failed when it worked.
    // (The value typed is IN BAND: an over-headroom value is refused inline and never
    // reaches the PUT.)
    const FRESH: MemorySettingsResponse = { ...MEMORY_PAYLOAD, max_cells_native: 300000, effective_ceiling: 300000 };
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(putMemorySettings).mockResolvedValue(FRESH as any);
    vi.mocked(getMemorySettings).mockRejectedValue(new Error('GET failed after PUT'));
    render(
      <MetaValueProvider value={{ ...META, memory: MEMORY_PAYLOAD }}>
        <Settings />
      </MetaValueProvider>,
    );

    const maxCells = (await screen.findByLabelText(
      i18n.t('settings.memoryMaxCellsNative', { ns: 'common' }),
    )) as HTMLInputElement;
    fireEvent.change(maxCells, { target: { value: '300000' } });
    // the mount-time seed GET has already run (it rejected here, so meta seeded the form);
    // saveMemory itself must make NO fallback GET because the PUT returns a body.
    const getCallsBeforeApply = vi.mocked(getMemorySettings).mock.calls.length;
    fireEvent.click(screen.getByRole('button', {
      name: i18n.t('settings.memoryApply', { ns: 'common' }),
    }));

    // The PUT's own payload is the fresh state: the field shows it, "Applied." renders, and NO error is
    // shown despite the GET failing.
    expect(await screen.findByTestId('memory-applied')).toBeTruthy();
    expect((screen.getByTestId('memory-max-cells') as HTMLInputElement).value).toBe('300000');
    expect(putMemorySettings).toHaveBeenCalledWith({ memory_budget_gb: 1.5, max_cells_native: 300000 });
    expect(vi.mocked(getMemorySettings).mock.calls.length).toBe(getCallsBeforeApply);
    expect(screen.queryByText(/GET failed after PUT/)).toBeNull();
    expect(screen.queryByText(i18n.t('settings.memoryApplyFailed', { ns: 'common' }))).toBeNull();
  });
});
