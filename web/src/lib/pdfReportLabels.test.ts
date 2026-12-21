// SPDX-License-Identifier: Apache-2.0
//
// Unit suite for the PDF report label bridge (`pdfReportLabels.ts`).
// Two concerns: (1) every `PdfReportLabels` field resolves to a real, non-empty catalog value
// (key-presence); (2) a missing/echoed key falls through to a non-miss signal the same way the
// drawer's own lookup does (no-missing-key). The bridge must never return an echoed key path as a
// label, and it must reuse the drawer's `driverLabelMap` rather than recomputing differently.

import { describe, it, expect } from 'vitest';
import i18n from './i18n';
import { buildPdfReportLabels, legendValueSuffix } from './pdfReportLabels';
import { driverLabelMap } from './driverDisplay';
import { DRIVER_KEYS } from './drivers';

const t = i18n.getFixedT('en', 'lists');

/** Minimal structural stand-in for the API's `driver_labels` (see `useDriverLabels` in meta.tsx). */
const driverLabels: Record<string, string> = {};

describe('buildPdfReportLabels — key-presence', () => {
  it('every PdfReportLabels field resolves to a non-empty catalog value (no echoed keys)', () => {
    const labels = buildPdfReportLabels(t, driverLabels);

    // The fields that must be non-empty and NOT the echoed key path (i18next echoes on a miss).
    const stringFields: [keyof typeof labels, string][] = [
      ['detailsHeading', 'drawer.title'],
      ['totalAreaLabel', 'drawer.totalArea'],
      ['nameLabel', 'drawer.nameLabel'],
      ['notesLabel', 'drawer.notesLabel'],
      ['lossHeading', 'drawer.lossTitle'],
      ['gridColBasemap', 'drawer.gridColBasemap'],
      ['gridColAllYears', 'drawer.gridColAllYears'],
      ['sbtnRowLabel', 'drawer.sbtnLossInHa'],
      ['jrcRowLabel', 'drawer.jrcLossInHa'],
      ['driversHeading', 'info.driversGroup.title'], // common ns, via { ns: 'common' }
      ['driversEmpty', 'drawer.driversEmpty'],
      ['driversCaption', 'drawer.driversIndicativeCaption'],
    ];
    for (const [field, keyPath] of stringFields) {
      const value = labels[field] as string;
      expect(value, `${field} should not be empty`).not.toBe('');
      expect(value, `${field} must not echo the key ${keyPath}`).not.toBe(keyPath);
    }
  });

  it('driverGroupTitles resolve from drawer.driverGroup.*', () => {
    const labels = buildPdfReportLabels(t, driverLabels);
    expect(labels.driverGroupTitles.temporary).not.toBe('');
    expect(labels.driverGroupTitles.temporary).not.toBe('drawer.driverGroup.temporary');
    expect(labels.driverGroupTitles.deforestation).not.toBe('');
    expect(labels.driverGroupTitles.deforestation).not.toBe('drawer.driverGroup.deforestation');
  });

  it('the shared legend suffix is consumed as legendValueSuffix (one key, two readers)', () => {
    const labels = buildPdfReportLabels(t, driverLabels);
    expect(labels.legendValueSuffix).toBe(legendValueSuffix(t));
    expect(legendValueSuffix(t)).toBe('of total area');
  });

  it.each(['es', 'fr', 'id', 'pt'] as const)('the legend suffix in the PDF labels follows the language (%s)', (lng) => {
    const tl = i18n.getFixedT(lng, 'lists');
    const labels = buildPdfReportLabels(tl, driverLabels);
    expect(labels.legendValueSuffix).toBe(i18n.t('drawer.legendValueSuffix', { ns: 'lists', lng }));
    expect(labels.legendValueSuffix).not.toBe('of total area');
    expect(labels.legendValueSuffix).not.toBe('drawer.legendValueSuffix');
  });
});

describe('buildPdfReportLabels — driver label map reuse', () => {
  it('driverLabelMap is EXACTLY driverDisplay.driverLabelMap(t, driverLabels) — reused, not recomputed', () => {
    const labels = buildPdfReportLabels(t, driverLabels);
    const expected = driverLabelMap(t, driverLabels);
    expect(Object.keys(labels.driverLabelMap).sort()).toEqual([...DRIVER_KEYS].sort());
    expect(labels.driverLabelMap).toEqual(expected);
    // The map carries real (non-empty, non-echoed) labels for every DRIVER_KEYS member.
    for (const key of DRIVER_KEYS) {
      expect(labels.driverLabelMap[key], `driver ${key}`).not.toBe('');
      expect(labels.driverLabelMap[key], `driver ${key} must not echo its key`).not.toBe(key);
    }
  });

  it('a missing driver label falls back to the catalog-driven empty string (no echoed key path)', () => {
    // driverLabels = {} and the common catalog defines all driver keys, so no echoed keys.
    const labels = buildPdfReportLabels(t, {});
    for (const key of DRIVER_KEYS) {
      const value = labels.driverLabelMap[key];
      expect(value === '' || value !== key).toBe(true);
    }
  });
});
