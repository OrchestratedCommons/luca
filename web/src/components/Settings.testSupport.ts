// SPDX-License-Identifier: Apache-2.0
//
// Fixtures shared by the Settings.*.test.tsx files: the base AppMeta payload and the memory settings responses
// (within-headroom and clamped).

import type { AppMeta, MemorySettingsResponse } from '../types/results';

// A base AppMeta payload so tests can drive the memory tree via MetaValueProvider
// (the same seam MetaProvider itself uses).
export const META: AppMeta = {
  loss_years: [], driver_keys: [], driver_labels: {}, none_floor_ha: 0, mixed_threshold: 0,
  show_eudr_badge: false, units: {},
};

// Shipped figures: parent 1.5 GB, shares 0.75/0.25/0.0 → affordable 50,331,648 and
// render_bound 2,073,394, headroom 2,073,394. max_cells_native is CONFIGURED 200,000
// (BELOW headroom → NOT clamped).
export const MEMORY_PAYLOAD: MemorySettingsResponse = {
  memory_budget_gb: 1.5,
  effective_source: 'operator_config',
  host_limit: { state: 'detected', value_gb: 8, probe: 'cgroup_v2', source_path: '/sys/fs/cgroup/memory.max' },
  cap_vs_host: 'within_limit',
  shares: { analysis_working_set: 0.75, native_render: 0.25, reserve: 0 },
  shares_editable: false,
  analysis_budget_bytes: 1351728000,
  render_budget_bytes: 402653184,
  affordable: 50331648,
  render_bound: 2073394,
  memory_headroom: 2073394,
  max_cells_native: 200000,
  max_cells_native_min: 40000,
  effective_ceiling: 200000,
  max_cells_native_clamped: false,
  ceiling_term: 'max_cells',
  // bounds: an 8 GB detected host, default reserve 3 GB, provisional 2.0 GB minimum
  host_ceiling_gb: 8,
  host_ceiling_source: 'detected',
  host_limit_override_gb: null,
  os_reserve_gb: 3,
  os_reserve_source: 'default',
  os_reserve_default_gb: 3,
  app_min_gb: 2,
  app_min_source: 'default',
  app_min_provisional: true,
  allocation_max_gb: 5,
  allocation_below_min: true,
  allocation_exceeds_max: false,
};

// A CLAMPED configuration: configured 5,000,000 ABOVE headroom 2,073,394,
// so effective_ceiling = 2,073,394 and max_cells_native_clamped is TRUE. The configured
// value in every clamped fixture MUST EXCEED the headroom; a value such as 200,000 sits in
// the non-clamped region and does not exercise the clamped display.
export const MEMORY_CLAMPED: MemorySettingsResponse = {
  ...MEMORY_PAYLOAD,
  max_cells_native: 5000000,
  effective_ceiling: 2073394,
  max_cells_native_clamped: true,
  ceiling_term: 'native_render',
};
