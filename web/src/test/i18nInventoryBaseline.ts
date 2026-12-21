// SPDX-License-Identifier: Apache-2.0

/**
 * Hand-reviewed real-tree inventory baseline, keyed by TEXT, not by line number.
 *
 * Each entry is `${repoRelativeFile}: ${text}` for one finding of the hardened scanner over the
 * default widened scope (`src/components` + `src/lib`). The scan is RAW: `realTreeFindings()` does NOT
 * apply the allowlist, so this file is the ratchet: it records what the detector still sees, allowlisted
 * or not.
 *
 * The real-tree test compares the live scan to this list as a MULTISET of (file, text), order-insensitive
 * (a literal that appears twice is listed twice). Line numbers are deliberately absent: an edit above a
 * reviewed literal moves it and must not turn the ratchet red. A baseline edit therefore means a literal
 * was ADDED or REMOVED (a new false positive to tighten in `isUserFacingCopy`, a real leak to remediate,
 * or a drained literal), never a move.
 *
 * What remains is exactly the residue the allowlist covers, and NOTHING else: `INV-allowlist-coherence`
 * proves every entry below is allowlisted and every allowlist entry matches an entry here.
 *
 * Current state: 17 findings across 4 files, all names: the app name, one language's own name ("Bahasa
 * Indonesia"), and product names with their copyright lines.
 */
export const EXPECTED_LEAKS: string[] = [
  "src/components/AppShell.tsx: LUC Analytics",
  "src/components/AppShell.tsx: LUC",
  "src/components/AppShell.tsx: Analytics",
  "src/components/LanguageSelector.tsx: Bahasa Indonesia",
  "src/lib/basemaps.ts: Google Maps",
  "src/lib/basemaps.ts: © Google",
  "src/lib/basemaps.ts: Google Satellite",
  "src/lib/basemaps.ts: © Google",
  "src/lib/basemaps.ts: Planet",
  "src/lib/basemaps.ts: © Planet",
  "src/lib/basemaps.ts: Sentinel-2 (Copernicus Data Space)",
  "src/lib/basemaps.ts: Google Maps",
  "src/lib/basemaps.ts: Google Satellite",
  "src/lib/basemaps.ts: Planet",
  "src/lib/googleMaps.ts: Google Maps",
  "src/lib/googleMaps.ts: Google Satellite",
  "src/lib/googleMaps.ts: Planet",
];
