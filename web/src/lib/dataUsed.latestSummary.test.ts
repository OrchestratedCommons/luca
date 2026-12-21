// SPDX-License-Identifier: Apache-2.0

// The Data used statement names each dataset's edition date and chooses the summary from the run's record.
// "Latest" is shown only when the run read WRI's list successfully.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import i18n from './i18n';
import { dataUsedLines, dataUsedSummary, profileLabel } from './dataUsed';
import type { DataUsed, DataUsedLine } from '../types/results';

const t = i18n.t.bind(i18n);

const line = (over: Partial<DataUsedLine> = {}): DataUsedLine => ({
  dataset: 'int_dist',
  version_id: 'v1',
  date: '2026-12-06T00:00:00Z',
  date_kind: 'manifest_updatetime',
  edition_date: '2026-12-06',
  source_kind: 's3',
  where: 's3',
  location: 's3://bucket/int_dist_v20261206.zarr',
  hash: 'h1',
  currency_state: 'current',
  profile_name: 'FY2025',
  ...over,
});

const latest: DataUsed = {
  recorded: true,
  recorded_at: '2026-12-19T00:00:00Z',
  profile: { name: '__latest__', state: 'applied', as_of: null },
  datasets: [line({ profile_name: '__latest__' })],
};

const base: DataUsed = {
  recorded: true,
  recorded_at: '2026-12-19T00:00:00Z',
  profile: { name: 'FY2025', state: 'applied', as_of: '2025-12-31' },
  datasets: [line()],
};

describe('dataUsedSummary choices and Latest label', () => {
  beforeEach(() => { void i18n.changeLanguage('en'); });

  it('T1 origin latest + ok gives summaryLatestRead', () => {
    const du: DataUsed = {
      ...latest,
      list_check: {
        checked_at: '2026-12-19T08:30:00Z', ok: true, cause: null,
        used_list_from: '2026-12-19T08:30:00Z', origin: 'latest', moved: [],
      },
    };
    const summary = dataUsedSummary(t, du);
    expect(summary).toBe(t('dataUsed.summaryLatestRead', {
      ns: 'common', date: '2026-12-19', count: 1, oldest: '2026-12-06', newest: '2026-12-06',
    }));
    expect(summary).toContain('Latest (manifest)');
    expect(summary).toContain('2026-12-19');
  });

  it('T1 origin switch + ok gives summarySwitchRead', () => {
    const du: DataUsed = {
      ...base,
      list_check: {
        checked_at: '2026-12-19T08:30:00Z', ok: true, cause: null,
        used_list_from: '2026-12-19T08:30:00Z', origin: 'switch', moved: [],
      },
    };
    const summary = dataUsedSummary(t, du);
    expect(summary).toBe(t('dataUsed.summarySwitchRead', {
      ns: 'common', date: '2026-12-19', profile: 'FY2025 (as of 2025-12-31)',
      count: 1, oldest: '2026-12-06', newest: '2026-12-06',
    }));
    expect(summary).toContain('for this run');
    expect(summary).toContain('FY2025');
  });

  it('T1 ok false gives summaryEarlierList and never says Latest without the not-read label', () => {
    const du: DataUsed = {
      ...latest,
      list_check: {
        checked_at: null, ok: false, cause: 'manifest timed out',
        used_list_from: '2026-12-03T00:00:00Z', origin: 'latest', moved: [],
      },
    };
    const summary = dataUsedSummary(t, du);
    expect(summary).toBe(t('dataUsed.summaryEarlierList', {
      ns: 'common', date: '2026-12-03', count: 1, oldest: '2026-12-06', newest: '2026-12-06',
    }));
    expect(summary).toContain('not Latest');
    expect(summary).not.toContain('Data: Latest (manifest)');
  });

  it('T1 a Latest profile with no list_check gives latestNotRead inside the existing summary', () => {
    const summary = dataUsedSummary(t, latest);
    const label = t('dataUsed.latestNotRead', { ns: 'common', name: 'Latest (manifest)' });
    expect(label).toBe('Latest (manifest) setup, from a saved WRI list (not read when the run started)');
    expect(summary).toBe(t('dataUsed.summary', {
      ns: 'common', profile: label, count: 1, oldest: '2026-12-06', newest: '2026-12-06',
    }));
    expect(summary).toContain(label);
    expect(summary).not.toBe(t('dataUsed.summary', {
      ns: 'common', profile: 'Latest (manifest)', count: 1, oldest: '2026-12-06', newest: '2026-12-06',
    }));
  });

  it('T1 any other setup gives the existing summary', () => {
    expect(dataUsedSummary(t, base)).toBe(t('dataUsed.summary', {
      ns: 'common', profile: 'FY2025 (as of 2025-12-31)', count: 1, oldest: '2026-12-06', newest: '2026-12-06',
    }));
  });

  it('T1 a modified Latest keeps its modified label', () => {
    const modified: DataUsed = {
      ...latest,
      profile: { name: '__latest__', state: 'modified', as_of: null },
    };
    expect(profileLabel(t, modified.profile, modified.list_check)).toBe(
      t('dataUsed.modified', { ns: 'common', name: 'Latest (manifest)' }),
    );
  });

  it('T1 dataUsedLines of the Latest record with no list_check has latestNotRead in its profile line', () => {
    const lines = dataUsedLines(t, latest);
    const label = t('dataUsed.latestNotRead', { ns: 'common', name: 'Latest (manifest)' });
    expect(lines[0]).toBe(t('dataUsed.profileLine', { ns: 'common', profile: label }));
    expect(lines.join('\n')).not.toContain('Dataset profile: Latest (manifest)\n');
  });

  it('T1 dataUsedLines follows the same rule for ok false', () => {
    const du: DataUsed = {
      ...latest,
      list_check: {
        checked_at: null, ok: false, cause: 'manifest timed out',
        used_list_from: '2026-12-03T00:00:00Z', origin: 'latest', moved: [],
      },
    };
    const label = t('dataUsed.latestNotRead', { ns: 'common', name: 'Latest (manifest)' });
    expect(dataUsedLines(t, du)[0]).toBe(t('dataUsed.profileLine', { ns: 'common', profile: label }));
  });

  it('T1 the summary range uses each line edition date, matching the Data used lines', () => {
    const du: DataUsed = {
      ...base,
      datasets: [line({ date: '2026-12-05T23:00:00Z', edition_date: '2026-12-06' })],
    };
    expect(dataUsedLines(t, du)[1]).toContain(t('dataUsed.updated', { ns: 'common', date: '2026-12-06' }));
    expect(dataUsedSummary(t, du)).toBe(t('dataUsed.summary', {
      ns: 'common', profile: 'FY2025 (as of 2025-12-31)', count: 1, oldest: '2026-12-06', newest: '2026-12-06',
    }));
  });

  it('T1 a read with no dated datasets keeps summaryNoDates instead of repeating date not recorded', () => {
    const du: DataUsed = {
      ...base,
      datasets: [line({ date: null, edition_date: null })],
      list_check: {
        checked_at: '2026-12-19T08:30:00Z', ok: true, cause: null,
        used_list_from: '2026-12-19T08:30:00Z', origin: 'latest', moved: [],
      },
    };
    expect(dataUsedSummary(t, du)).toBe(t('dataUsed.summaryNoDates', {
      ns: 'common', profile: 'FY2025 (as of 2025-12-31)', count: 1,
    }));
  });

  it('T1 the summary names the alerts edition when the alerts dataset has an edition date', () => {
    const du: DataUsed = {
      ...base,
      datasets: [
        line(),
        line({ dataset: 'alerts', edition_date: '2026-12-06' }),
      ],
    };
    expect(dataUsedSummary(t, du)).toContain(
      t('dataUsed.alertsEdition', { ns: 'common', date: '2026-12-06' }),
    );
  });
});

describe('Data used edition dates', () => {
  beforeEach(() => { void i18n.changeLanguage('en'); });

  it('T2 a line with edition_date shows the edition date, not the raw version date', () => {
    const du: DataUsed = {
      ...base,
      datasets: [line({ date: '2026-12-05T23:00:00Z', date_kind: 'copied', edition_date: '2026-12-06' })],
    };
    const datasetLine = dataUsedLines(t, du)[1];
    expect(datasetLine).toContain('2026-12-06');
    expect(datasetLine).toContain(t('dataUsed.updated', { ns: 'common', date: '2026-12-06' }));
    expect(datasetLine).not.toContain('2026-12-05');
    expect(datasetLine).not.toContain(t('dataUsed.copied', { ns: 'common', date: '2026-12-05' }));
  });

  it('T2 a line without edition_date keeps the copied/updated words', () => {
    const du: DataUsed = {
      ...base,
      datasets: [
        line({ dataset: 'pixel_area', date: '2025-07-08T00:00:00Z', date_kind: 'manifest_updatetime', edition_date: null }),
        line({ dataset: 'sbtn_area', date: '2025-07-08T00:00:00Z', date_kind: 'copied', edition_date: null }),
      ],
    };
    const lines = dataUsedLines(t, du);
    expect(lines[1]).toContain(t('dataUsed.updated', { ns: 'common', date: '2025-07-08' }));
    expect(lines[2]).toContain(t('dataUsed.copied', { ns: 'common', date: '2025-07-08' }));
  });

  it('T2 negative control: web/src/lib never derives an edition date from a location name', () => {
    const root = join(process.cwd(), 'src', 'lib');
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return walk(path);
      return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
    });
    const locationDatePattern = /v\(?\\d(?:\{8\}|\{4\}|\[0-9\])|\\bv\\d\{8\}/;
    const offenders = walk(root).filter((path) => locationDatePattern.test(readFileSync(path, 'utf-8')));
    expect(offenders).toEqual([]);
  });
});

describe('new locale keys', () => {
  const commonKeys = ['dataUsed.latestNotRead', 'dataUsed.summaryLatestRead', 'dataUsed.summarySwitchRead',
    'dataUsed.summaryEarlierList', 'dataUsed.alertsEdition'];
  const alertsKeys = ['window.editionLine', 'window.editionLineNoList'];
  const get = (obj: Record<string, any>, key: string): unknown =>
    key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), obj);

  it('T4 new keys exist in all five locales', () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      const common = JSON.parse(readFileSync(join(process.cwd(), 'src', 'locales', lng, 'common.json'), 'utf-8'));
      const alerts = JSON.parse(readFileSync(join(process.cwd(), 'src', 'locales', lng, 'alerts.json'), 'utf-8'));
      for (const key of commonKeys) expect(typeof get(common, key), `${lng} ${key}`).toBe('string');
      for (const key of alertsKeys) expect(typeof get(alerts, key), `${lng} ${key}`).toBe('string');
    }
  });
});
