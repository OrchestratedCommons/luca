// SPDX-License-Identifier: Apache-2.0

// Controlled-vocabulary coverage, DERIVED from the enum sources.
//
// The required key set is computed from the vocabularies (driver keys, analysis tags,
// class-(c) Literal members) rather than hand-listed, so a new backend enum member
// widens the requirement automatically and shows up as a missing catalog key instead
// of silently rendering raw English.
//
// Pure module — no React, no i18next instance.

export interface VocabSources {
  /** app/results/drivers.py :: DRIVER_KEYS */
  driverKeys: readonly string[];
  /** app/results/bridge.py :: analyses=(...) */
  analysisTags: readonly string[];
  /** app/core/models.py :: phase: Literal[...] */
  phases: readonly string[];
  /** app/core/models.py :: status: Literal[...] */
  statuses: readonly string[];
  /** app/api/schemas.py :: BindingTerm = Literal[...] — the FOUR members. */
  bindingTerms: readonly string[];
}

/** Keys that are not derivable from a backend enum and so are named explicitly. */
export const NON_ENUM_VOCAB_KEYS: readonly string[] = [
  'drivers.dominant.single',
  'drivers.dominant.mixedTop',
  'drivers.dominant.mixedTie',
  'drivers.dominant.noneDetected',
  'drivers.provisionalNotice',
  // Settings provider status — not a Python Literal.
  'enums.providerStatus.configured',
];

/** Every catalog key the controlled vocabulary requires, for one locale. */
export function requiredVocabKeys(sources: VocabSources): string[] {
  return [
    ...sources.driverKeys.flatMap((k) => [`drivers.${k}.label`, `drivers.${k}.description`]),
    ...sources.analysisTags.map((tag) => `analysisTags.${tag}`),
    ...sources.phases.map((v) => `enums.phase.${v}`),
    ...sources.statuses.map((v) => `enums.status.${v}`),
    // binding_term's members are a backend Literal (app/api/schemas.py), so
    // their labels arrive through the SAME derivation as enums.phase/status: a new member
    // widens the requirement automatically and surfaces as a missing catalog key, never
    // as raw English. They are NOT hand-listed here (NON_ENUM_VOCAB_KEYS stays unchanged).
    ...sources.bindingTerms.map((v) => `enums.bindingTerm.${v}`),
    ...NON_ENUM_VOCAB_KEYS,
  ];
}

function lookup(catalog: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<any>((node, part) => (node == null ? undefined : node[part]), catalog as any);
}

/**
 * The required keys that are absent (or blank) in one locale's `common` catalog.
 * Returns the key PATHS so a failing assertion names what is missing.
 */
export function missingVocabKeys(commonCatalog: unknown, sources: VocabSources): string[] {
  return requiredVocabKeys(sources).filter((path) => {
    const value = lookup(commonCatalog, path);
    return typeof value !== 'string' || value.trim() === '';
  });
}
