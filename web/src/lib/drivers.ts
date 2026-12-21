// SPDX-License-Identifier: Apache-2.0

// Column ordering + the stable enum contract (mirrors app/results/drivers.py DRIVER_KEYS).
// Display labels come from the locale catalog (`drivers.<key>.label`) via
// lib/driverDisplay.ts. GET /api/meta.driver_labels is a NON-DISPLAY fallback only.
export const DRIVER_KEYS = [
  "perm_agric", "hard_commod", "shift_cult", "logging",
  "wildfire", "settle_infra", "other_nat",
] as const;

export type DriverKey = (typeof DRIVER_KEYS)[number];