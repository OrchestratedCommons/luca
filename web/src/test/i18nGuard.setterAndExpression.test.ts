// SPDX-License-Identifier: Apache-2.0

// The guard's detectors for English that reaches the screen through a state setter, a UI attribute expression
// (a ternary or a fallback), a confirm/alert dialog or an EmptyState `message`. Each positive pins the exact text;
// each negative is a shape that must stay silent.

import { describe, expect, it } from 'vitest';
import { scanText } from '../../scripts/check-i18n.mjs';

const texts = (source: string) => scanText(source).map((f: { text: string }) => f.text);

describe('UI-text state setters', () => {
  it('flags a literal handed to an error/notice/message setter, also as a fallback', () => {
    expect(texts("setNotice('Delete failed');")).toEqual(['Delete failed']);
    expect(texts("setError(err instanceof Error ? err.message : 'Failed to load list');")).toEqual(['Failed to load list']);
    expect(texts("setSoftNote('Upload discarded.');")).toEqual(['Upload discarded.']);
    expect(texts("setPreflightError('Failed to check local area size');")).toEqual(['Failed to check local area size']);
  });

  it('stays silent on code tokens, t() keys and setters that are not UI text', () => {
    expect(texts("setStatus('error');")).toEqual([]);
    expect(texts("setMode('copy');")).toEqual([]);
    expect(texts("setError(t('state.loadResultsFailed'));")).toEqual([]);
    expect(texts("setJobError(code ? t(`settings.downloadRefused.${code}`, { defaultValue: code }) : t('settings.downloadFailed'));")).toEqual([]);
    expect(texts("setDownloadError(null);")).toEqual([]);
  });
});

describe('UI attribute expressions and dialogs', () => {
  it('flags literals in a ternary or fallback inside aria-label / title / message', () => {
    expect(texts("aria-label={open ? 'Collapse drivers' : 'Expand drivers'}")).toEqual(['Collapse drivers', 'Expand drivers']);
    expect(texts('<span title={tie ? "Multiple drivers have equal top areas" : undefined}>')).toEqual(['Multiple drivers have equal top areas']);
    expect(texts("aria-label={label ?? title ?? 'More info'}")).toEqual(['More info']);
    expect(texts("title={!ytd ? `No data yet for ${year}` : undefined}")).toEqual(['No data yet for']);
  });

  it('flags an EmptyState message attribute and a confirm() literal', () => {
    expect(texts('<EmptyState message="No lists found" />')).toEqual(['No lists found']);
    expect(texts('if (!window.confirm(`Delete list "${l.name}"? This cannot be undone.`)) return;'))
      .toEqual(['Delete list " "? This cannot be undone.']);
  });

  it('stays silent on translated attribute expressions and dialogs', () => {
    expect(texts("aria-label={open ? t('drawer.collapseDrivers') : t('drawer.expandDrivers')}")).toEqual([]);
    expect(texts("<EmptyState message={t('state.noData')} />")).toEqual([]);
    expect(texts("if (!window.confirm(t('table.deleteConfirm', { name: l.name }))) return;")).toEqual([]);
  });
});
