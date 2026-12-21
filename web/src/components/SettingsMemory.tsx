// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getMemorySettings, putMemorySettings } from '../api/endpoints';
import type { MemorySettingsResponse, MemorySettingsUpdate } from '../types/results';
import { enumLabel } from '../lib/driverDisplay';
import { getLocale } from '../lib/i18n';
import { useMeta } from '../lib/meta';
import SettingsInfoChip from './SettingsInfoChip';

/** The Memory section of the Settings page. */
const SettingsMemory: React.FC = () => {
  const { t } = useTranslation('common');
  // ── the memory settings model ─────────
  // One parent (memory allocated to the application) bounded above by the host ceiling minus the OS
  // reserve and below (as a warning only) by the recommended app minimum; named subsidiary shares
  // (read-only derived, restart-bound); and the max-cells-at-native control bounded to the share-derived
  // headroom. Editable and persisted in the runtime overlay: the host ceiling (typed when the probe cannot
  // determine one, or an explicit Override of a detected limit), the OS reserve, the allocation and max
  // cells. The server enforces every bound (422); the same rules are mirrored inline here so Apply is
  // disabled with the reason named before any request. A value above the max-cells ceiling is refused
  // inline, never silently clamped.
  //
  // `useMeta()` collapses the boot window and a fetch failure into `meta === null`. The memory tree must
  // distinguish "not yet loaded" from "loaded" and must never render a figure it did not receive: there
  // is no baked-in fallback for any derived number.
  const meta = useMeta();
  const metaMemory = meta?.memory ?? null;
  const [memory, setMemory] = useState<MemorySettingsResponse | null>(null);
  // the recommended app minimum is read-only (config-sourced), not a form field.
  type MemoryForm = {
    hostLimitGb: string;
    hostOverride: boolean;
    osReserveGb: string;
    memoryBudgetGb: string;
    maxCellsNative: string;
  };
  const seedMemoryForm = (m: MemorySettingsResponse): MemoryForm => ({
    hostLimitGb:
      m.host_limit_override_gb != null
        ? String(m.host_limit_override_gb)
        : m.host_ceiling_source === 'detected' && m.host_ceiling_gb != null
          ? String(m.host_ceiling_gb)
          : '',
    hostOverride: m.host_ceiling_source === 'override',
    osReserveGb: String(m.os_reserve_gb),
    memoryBudgetGb: String(m.memory_budget_gb),
    maxCellsNative: String(m.max_cells_native),
  });
  const [memoryForm, setMemoryForm] = useState<MemoryForm>({
    hostLimitGb: '',
    hostOverride: false,
    osReserveGb: '',
    memoryBudgetGb: '',
    maxCellsNative: '',
  });
  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryError, setMemoryError] = useState('');
  const [memoryApplied, setMemoryApplied] = useState(false);
  const [openChip, setOpenChip] = useState<string | null>(null);

  // The section is seeded from a fresh GET /api/settings/memory on every mount. The /api/meta copy is
  // fetched once at app boot (MetaProvider), so seeding from it alone would show the boot-time values after
  // every navigation back to Settings. meta remains the fallback when the GET is unavailable.
  const [memoryLoadedFromApi, setMemoryLoadedFromApi] = useState(false);
  useEffect(() => {
    let cancelled = false;
    getMemorySettings()
      .then((fresh) => {
        if (cancelled || !fresh) return;
        setMemory(fresh);
        setMemoryForm(seedMemoryForm(fresh));
        setMemoryError('');
        setMemoryLoadedFromApi(true);
      })
      .catch(() => { /* fall back to the meta copy below */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (memoryLoadedFromApi) return;
    setMemory(metaMemory);
    if (metaMemory) {
      setMemoryForm(seedMemoryForm(metaMemory));
      setMemoryError('');
    }
  }, [metaMemory, memoryLoadedFromApi]);

  const fmtCells = (n: number) => n.toLocaleString(getLocale());
  const fmtGb = (n: number) => n.toLocaleString(getLocale(), { maximumFractionDigits: 3 });
  const fmtMillions = (n: number) =>
    n >= 1_000_000 ? `${(n / 1_000_000).toLocaleString(getLocale(), { maximumFractionDigits: 2 })} M` : fmtCells(n);

  // cap_vs_host === "unknown" renders as unknown, never as within_limit: an unprobeable container is
  // could-not-look, not a pass. An `exceeds` verdict is displayed, never swallowed.
  // There is no separate "Host memory limit unknown." / "Within the host memory limit." line (a non-editable
  // line with no auto-sensed value serves no purpose); the allocation's parenthetical carries the bound.

  const setMemoryField = (patch: Partial<MemoryForm>) => {
    setMemoryForm((prev) => ({ ...prev, ...patch }));
    setMemoryApplied(false);
  };

  const positive = (raw: string): number | null => {
    if (raw.trim() === '') return null;
    const v = Number(raw);
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  const positiveInt = (raw: string): number | null => {
    if (raw.trim() === '') return null;
    const v = Number(raw);
    return Number.isInteger(v) && v > 0 ? v : null;
  };

  // ── the inline mirror of the server's bounds (the server is the authority; a 422 surfaces verbatim) ──
  type MemoryDerived = {
    hostDetected: boolean;
    detectedGb: number | null;
    ceilingGb: number | null;
    reserveGb: number | null;
    appMinGb: number | null;
    allocationGb: number | null;
    allocationMaxGb: number | null;
    headroom: number;
    maxCells: number | null;
    blocking: string[];
    warnings: string[];
  };
  const deriveMemory = (m: MemorySettingsResponse, f: MemoryForm): MemoryDerived => {
    const hostDetected = m.host_limit.state === 'detected' && m.host_limit.value_gb != null;
    const detectedGb = hostDetected ? m.host_limit.value_gb : null;
    const typedCeiling = positive(f.hostLimitGb);
    const ceilingGb = hostDetected && !f.hostOverride ? detectedGb : typedCeiling;
    const reserveGb = positive(f.osReserveGb);
    // the recommended minimum is the payload's read-only value (config, else the provisional default)
    const appMinGb: number | null = Number.isFinite(m.app_min_gb) && m.app_min_gb > 0 ? m.app_min_gb : null;
    const allocationGb = positive(f.memoryBudgetGb);
    const allocationMaxGb = ceilingGb != null && reserveGb != null ? ceilingGb - reserveGb : null;
    // the headroom the typed allocation would have: the payload's bytes-per-cell ratios, the payload's shares
    const bytesPerAnalysisCell = m.affordable > 0 ? m.analysis_budget_bytes / m.affordable : null;
    const bytesPerRenderCell = m.render_bound > 0 ? m.render_budget_bytes / m.render_bound : null;
    const headroomFor = (gb: number): number => {
      if (bytesPerAnalysisCell == null || bytesPerRenderCell == null) return m.memory_headroom;
      const bytes = gb * 1024 ** 3;
      return Math.min(
        Math.floor(Math.floor(bytes * m.shares.analysis_working_set) / bytesPerAnalysisCell),
        Math.floor(Math.floor(bytes * m.shares.native_render) / bytesPerRenderCell),
      );
    };
    const headroom =
      allocationGb != null && allocationGb !== m.memory_budget_gb ? headroomFor(allocationGb) : m.memory_headroom;
    const maxCells = positiveInt(f.maxCellsNative);
    const blocking: string[] = [];
    const warnings: string[] = [];
    if (hostDetected && f.hostOverride && typedCeiling != null && detectedGb != null && typedCeiling > detectedGb) {
      blocking.push(t('settings.memoryHostOverrideTooHigh', { detected: fmtGb(detectedGb) }));
    }
    if (reserveGb == null) blocking.push(t('settings.memoryOsReserveInvalid'));
    else if (ceilingGb != null && reserveGb >= ceilingGb) {
      blocking.push(t('settings.memoryOsReserveTooHigh', { ceiling: fmtGb(ceilingGb) }));
    }
    if (allocationGb == null) blocking.push(t('settings.memoryBudgetInvalid'));
    else {
      if (allocationMaxGb != null && allocationGb > allocationMaxGb + 1e-9) {
        blocking.push(t('settings.memoryAllocationExceeds', { max: fmtGb(Math.max(0, allocationMaxGb)) }));
      }
      if (appMinGb != null && allocationGb < appMinGb) {
        warnings.push(t('settings.memoryAllocationBelowMin', { value: fmtGb(allocationGb), min: fmtGb(appMinGb) }));
      }
    }
    if (maxCells == null) blocking.push(t('settings.memoryMaxCellsInvalid'));
    else if (maxCells < m.max_cells_native_min) {
      blocking.push(t('settings.memoryMaxCellsBelowFloor', { floor: fmtCells(m.max_cells_native_min) }));
    } else if (maxCells > headroom) {
      blocking.push(
        t('settings.memoryMaxCellsAboveHeadroom', {
          headroom: fmtCells(headroom),
          gb: allocationGb != null ? fmtGb(allocationGb) : fmtGb(m.memory_budget_gb),
        }),
      );
    }
    return { hostDetected, detectedGb, ceilingGb, reserveGb, appMinGb, allocationGb, allocationMaxGb, headroom, maxCells, blocking, warnings };
  };
  const memoryDerived = memory ? deriveMemory(memory, memoryForm) : null;

  const saveMemory = async () => {
    if (!memory || memorySaving) return;
    const d = deriveMemory(memory, memoryForm);
    if (d.blocking.length > 0) {
      // the inline mirror already names the rule; the button is disabled too
      setMemoryError(d.blocking[0]);
      return;
    }
    setMemorySaving(true);
    setMemoryError('');
    setMemoryApplied(false);
    const body: MemorySettingsUpdate = {
      memory_budget_gb: d.allocationGb as number,
      max_cells_native: d.maxCells as number,
    };
    // the bound keys ride only when they changed (nothing is written that was not edited)
    if (d.reserveGb != null && d.reserveGb !== memory.os_reserve_gb) body.os_reserve_gb = d.reserveGb;
    // app_min_gb never rides the PUT (read-only config; the API answers 422 to it)
    const typedCeiling = positive(memoryForm.hostLimitGb);
    if (d.hostDetected && !memoryForm.hostOverride) {
      if (memory.host_limit_override_gb != null) body.clear_host_limit = true; // "Use detected"
    } else if (typedCeiling != null) {
      if (typedCeiling !== memory.host_limit_override_gb) body.host_limit_gb = typedCeiling;
    } else if (memory.host_limit_override_gb != null) {
      body.clear_host_limit = true; // an entered ceiling was cleared
    }
    try {
      // The post-write refresh renders what the API actually returned, never optimistic local state.
      // `putMemorySettings` returns the freshly-loaded payload; a second round-trip is only a fallback for a
      // body-less PUT. A PUT that succeeded must never land in catch because a follow-up GET failed.
      let fresh = await putMemorySettings(body);
      if (!fresh) fresh = await getMemorySettings();
      setMemory(fresh);
      setMemoryForm(seedMemoryForm(fresh));
      setMemoryApplied(true);
    } catch (err: unknown) {
      // the server's 422 names the key and the bound; surface it verbatim (never a generic validation error)
      setMemoryError(err instanceof Error ? err.message : t('settings.memoryApplyFailed'));
    } finally {
      setMemorySaving(false);
    }
  };

  /** An info chip: a real button (keyboard reachable) that toggles a `role="note"` panel with the formula. */
  const chip = (id: string, field: string, text: string) => (
    <SettingsInfoChip
      id={id}
      ariaLabel={t('settings.chipAbout', { field })}
      text={text}
      open={openChip === id}
      onToggle={() => setOpenChip(openChip === id ? null : id)}
    />
  );

  return (
    <section className="settings-memory" data-testid="settings-section-memory" aria-label={t('settings.memoryTitle')}>
      <h2>{t('settings.memoryTitle')}</h2>
      {memory && memoryDerived ? (
        <div className="settings-memory-card">
          {/* 1. ENVIRONMENT — the host ceiling: detected read-only + explicit Override, or entered */}
          <div className="settings-memory-group" data-testid="memory-group-environment">
            <h3>
              {t('settings.memoryEnvHeading')}{' '}
              <span className="settings-badge is-live">{t('settings.memoryLive')}</span>
            </h3>
            <label className="settings-memory-field">
              {t('settings.memoryHostLimitLabel')}
              <input
                type="text"
                inputMode="decimal"
                data-testid="memory-host-limit"
                readOnly={memoryDerived.hostDetected && !memoryForm.hostOverride}
                aria-readonly={memoryDerived.hostDetected && !memoryForm.hostOverride}
                value={
                  memoryDerived.hostDetected && !memoryForm.hostOverride && memoryDerived.detectedGb != null
                    ? String(memoryDerived.detectedGb)
                    : memoryForm.hostLimitGb
                }
                onChange={(e) => setMemoryField({ hostLimitGb: e.target.value })}
              />
            </label>
            {chip('host', t('settings.memoryHostLimitLabel'), t('settings.chipHostLimit'))}
            {memoryDerived.hostDetected ? (
              <>
                <p className="settings-status" data-testid="memory-host-detected">
                  {t('settings.memoryHostDetected', {
                    probe: memory.host_limit.probe ?? '',
                    path: memory.host_limit.source_path ?? '',
                  })}
                </p>
                {memoryForm.hostOverride && memoryDerived.detectedGb != null && memoryDerived.ceilingGb != null ? (
                  <p className="settings-status" data-testid="memory-host-overridden">
                    {t('settings.memoryHostOverridden', {
                      detected: fmtGb(memoryDerived.detectedGb),
                      value: fmtGb(memoryDerived.ceilingGb),
                    })}
                  </p>
                ) : null}
                <button
                  type="button"
                  className="settings-probe-button"
                  data-testid="memory-host-override"
                  onClick={() =>
                    setMemoryField(
                      memoryForm.hostOverride
                        ? { hostOverride: false, hostLimitGb: String(memoryDerived.detectedGb ?? '') }
                        : { hostOverride: true, hostLimitGb: String(memory.host_limit_override_gb ?? memoryDerived.detectedGb ?? '') },
                    )
                  }
                >
                  {memoryForm.hostOverride ? t('settings.memoryHostUseDetected') : t('settings.memoryHostOverride')}
                </button>
              </>
            ) : (
              <p className="settings-status" data-testid="memory-host-not-detected">
                {t('settings.memoryHostNotDetected')}
              </p>
            )}
          </div>

          {/* 2. THIS APP — OS reserve (editable), the read-only recommended minimum (before the allocation
              field to guide the entry), allocation bounded to ceiling - reserve; below the minimum is a
              warning. Layout: each field is label line -> [info chip] [parenthetical, smaller] -> value
              entry; the chip sits to the left of the parenthetical. */}
          <div className="settings-memory-group" data-testid="memory-group-app">
            <h3>
              {t('settings.memoryAppHeading')}{' '}
              <span className="settings-badge is-live">{t('settings.memoryLive')}</span>
            </h3>
            <div className="settings-memory-field" data-testid="memory-field-os-reserve" data-source={memory.os_reserve_source}>
              <label className="settings-memory-field-label" htmlFor="memory-os-reserve-input">
                {t('settings.memoryOsReserveLabel')}
              </label>
              <div className="settings-memory-field-note" data-testid="memory-os-reserve-note">
                {chip('reserve', t('settings.memoryOsReserveLabel'), t('settings.chipOsReserve'))}
                <small className="settings-memory-parenthetical">
                  ({t('settings.memoryOsReserveDefault', { value: fmtGb(memory.os_reserve_default_gb) })})
                </small>
              </div>
              <input
                id="memory-os-reserve-input"
                type="text"
                inputMode="decimal"
                data-testid="memory-os-reserve"
                value={memoryForm.osReserveGb}
                onChange={(e) => setMemoryField({ osReserveGb: e.target.value })}
              />
            </div>

            {/* The recommended minimum: read-only text sourced from config (provisional default 2.0 GB
                until measured), placed before the allocation field to guide the entry; never an input, never a PUT key. */}
            <p className="settings-memory-readonly" data-testid="memory-app-min-readonly" data-source={memory.app_min_source}>
              {chip('appmin', t('settings.memoryAppMinLabel'), t('settings.chipAppMin'))}
              <span data-testid="memory-app-min-value">
                {t('settings.memoryAppMinReadOnly', { value: fmtGb(memory.app_min_gb) })}
              </span>
              {memory.app_min_provisional ? (
                <span className="settings-badge is-provisional" data-testid="memory-app-min-provisional">
                  {t('settings.memoryAppMinProvisional')}
                </span>
              ) : null}
            </p>

            <div className="settings-memory-field" data-testid="memory-field-allocation">
              <label className="settings-memory-field-label" htmlFor="memory-allocation-input">
                {t('settings.memoryParentLabel')}
              </label>
              <div className="settings-memory-field-note" data-testid="memory-allocation-note">
                {chip('allocation', t('settings.memoryParentLabel'), t('settings.chipAllocation'))}
                <small className="settings-memory-parenthetical" data-testid="memory-allocation-allowed">
                  ({memoryDerived.ceilingGb != null && memoryDerived.reserveGb != null
                    ? t('settings.memoryAllocationAllowed', {
                        max: fmtGb(Math.max(0, memoryDerived.ceilingGb - memoryDerived.reserveGb)),
                        ceiling: fmtGb(memoryDerived.ceilingGb),
                        reserve: fmtGb(memoryDerived.reserveGb),
                      })
                    : t('settings.memoryAllocationUnknownCeiling')})
                </small>
              </div>
              <input
                id="memory-allocation-input"
                type="text"
                inputMode="decimal"
                data-testid="memory-allocation"
                value={memoryForm.memoryBudgetGb}
                onChange={(e) => setMemoryField({ memoryBudgetGb: e.target.value })}
              />
            </div>
            {memoryDerived.warnings.map((w) => (
              <p key={w} className="settings-memory-warning" role="status" data-testid="memory-warning">
                {w}
              </p>
            ))}
          </div>

          {/* 3. HOW THE ALLOCATION IS SPLIT — the three shares are read-only derived: a real table with column
              headings and an info chip per column; restart-bound (config.yaml). `shares_editable` is a constant
              false; read the flag rather than inferring editability from the presence of a value. */}
          <div className="settings-memory-group" data-testid="memory-group-split">
            <h3>
              {t('settings.memorySplitHeading')}{' '}
              <span className="settings-badge is-restart" data-testid="memory-restart-bound">
                {t('settings.memoryRestartBound')}
              </span>
            </h3>
            {/* The column headers live inside the table, aligned with their values (the three numeric
                columns right-aligned, header and cell alike); the table wraps its text and scrolls inside its own
                box rather than spilling past the card's right edge. */}
            <div className="settings-memory-table-wrap">
            <table
              className="settings-memory-table"
              data-testid="memory-shares-table"
              data-shares-editable={String(memory.shares_editable === false ? false : true)}
            >
              <caption>{t('settings.memorySplitHeading')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('settings.memoryColPurpose')}</th>
                  <th scope="col" className="is-numeric">
                    <span className="settings-memory-th-label">
                      {chip('share', t('settings.memoryColShare'), t('settings.chipShare'))}
                      {t('settings.memoryColShare')}
                    </span>
                  </th>
                  <th scope="col" className="is-numeric">
                    <span className="settings-memory-th-label">
                      {chip('budget', t('settings.memoryColBudget'), t('settings.chipBudget', {
                          share: memory.shares.analysis_working_set.toLocaleString(getLocale(), { maximumFractionDigits: 2 }),
                          gb: fmtGb(memory.memory_budget_gb),
                          bytes: fmtCells(memory.analysis_budget_bytes),
                          result: fmtGb(memory.analysis_budget_bytes / 1024 ** 3),
                        }))}
                      {t('settings.memoryColBudget')}
                    </span>
                  </th>
                  <th scope="col" className="is-numeric">
                    <span className="settings-memory-th-label">
                      {chip('cells', t('settings.memoryColCells'), t('settings.chipCells', {
                          analysisBytes: fmtCells(memory.analysis_budget_bytes),
                          affordable: fmtCells(memory.affordable),
                          renderBytes: fmtCells(memory.render_budget_bytes),
                          renderBound: fmtCells(memory.render_bound),
                        }))}
                      {t('settings.memoryColCells')}
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">{t('settings.memoryShareAnalysis')}</th>
                  <td className="is-numeric">{memory.shares.analysis_working_set.toLocaleString(getLocale(), { maximumFractionDigits: 2 })}</td>
                  <td className="is-numeric">{fmtGb(memory.analysis_budget_bytes / 1024 ** 3)}</td>
                  <td className="is-numeric">{t('settings.memoryShareAffordable', { cells: `${fmtCells(memory.affordable)} (${fmtMillions(memory.affordable)})` })}</td>
                </tr>
                <tr>
                  <th scope="row">{t('settings.memoryShareNative')}</th>
                  <td className="is-numeric">{memory.shares.native_render.toLocaleString(getLocale(), { maximumFractionDigits: 2 })}</td>
                  <td className="is-numeric">{fmtGb(memory.render_budget_bytes / 1024 ** 3)}</td>
                  <td className="is-numeric">{t('settings.memoryShareRenderBound', { cells: `${fmtCells(memory.render_bound)} (${fmtMillions(memory.render_bound)})` })}</td>
                </tr>
                <tr>
                  <th scope="row">{t('settings.memoryShareReserve')}</th>
                  <td className="is-numeric">{memory.shares.reserve.toLocaleString(getLocale(), { maximumFractionDigits: 2 })}</td>
                  <td className="is-numeric">{fmtGb(memory.memory_budget_gb * memory.shares.reserve)}</td>
                  <td className="is-numeric">—</td>
                </tr>
              </tbody>
            </table>
            </div>
            <p className="settings-status" data-testid="memory-headroom">
              {t('settings.memoryHeadroom', {
                affordable: fmtCells(memory.affordable),
                renderBound: fmtCells(memory.render_bound),
                headroom: fmtCells(memory.memory_headroom),
                term: enumLabel(t, 'bindingTerm', memory.affordable <= memory.render_bound ? 'analysis_working_set' : 'native_render'),
              })}
              {chip('headroom', t('settings.memoryColCells'), t('settings.chipHeadroom'))}
            </p>
            {/* Static helper text, not a pending affordance (the "restart to apply" phrase must not appear). */}
            <p className="settings-status">{t('settings.memorySharesHelper')}</p>
          </div>

          {/* 4. RENDER DETAIL — max cells at native between the floor and the dynamic ceiling (= memory headroom);
              a value outside the band is refused inline and Apply is disabled. */}
          <div className="settings-memory-group" data-testid="memory-group-render">
            <h3>
              {t('settings.memoryRenderHeading')}{' '}
              <span className="settings-badge is-live">{t('settings.memoryLive')}</span>
            </h3>
            <label className="settings-memory-field">
              {t('settings.memoryMaxCellsNative')}
              <input
                type="text"
                inputMode="numeric"
                data-testid="memory-max-cells"
                min={String(memory.max_cells_native_min)}
                value={memoryForm.maxCellsNative}
                onChange={(e) => setMemoryField({ maxCellsNative: e.target.value })}
              />
            </label>
            {chip('maxcells', t('settings.memoryMaxCellsNative'), t('settings.chipMaxCells'))}
            <p className="settings-status" data-testid="memory-max-cells-allowed">
              {t('settings.memoryMaxCellsAllowed', {
                floor: fmtCells(memory.max_cells_native_min),
                ceiling: fmtCells(memoryDerived.headroom),
              })}
            </p>
            <p className="settings-status">
              {t('settings.memoryEffectiveCeiling', {
                ceiling: fmtCells(memory.effective_ceiling),
                term: enumLabel(t, 'bindingTerm', memory.ceiling_term),
              })}
            </p>
            {/* The clamp disclosure: a stored value above the headroom (config file, or an allocation
                lowered afterwards) is clamped at resolution and disclosed here with both numbers and the term. */}
            {memory.max_cells_native_clamped && (
              <p className="settings-memory-clamp" role="status" data-memory-clamp-disclosure="true">
                {t('settings.memoryClampDisclosure', {
                  configured: fmtCells(memory.max_cells_native),
                  effective: fmtCells(memory.effective_ceiling),
                  term: enumLabel(t, 'bindingTerm', memory.ceiling_term),
                })}
              </p>
            )}
            <p className="settings-status">{t('settings.memoryTierCacheNote')}</p>
          </div>

          {memoryDerived.blocking.map((b) => (
            <p key={b} className="settings-error" role="alert" data-testid="memory-blocking">
              {b}
            </p>
          ))}
          <button
            data-testid="memory-apply"
            disabled={memorySaving || memoryDerived.blocking.length > 0}
            onClick={saveMemory}
          >
            {t('settings.memoryApply')}
          </button>
          <span className="settings-status settings-memory-apply-note">{t('settings.memoryApplyNote')}</span>
          {memoryApplied ? (
            <p className="settings-probe-result is-ok" role="status" data-testid="memory-applied">
              {t('settings.memoryApplied')}
            </p>
          ) : null}
          {memoryError ? <p className="settings-error" data-testid="memory-error">{memoryError}</p> : null}
        </div>
      ) : (
        <p className="settings-status">{t('settings.memoryUnavailable')}</p>
      )}
    </section>
  );
};

export default SettingsMemory;
