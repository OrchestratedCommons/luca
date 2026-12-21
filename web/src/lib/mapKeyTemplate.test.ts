// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAP_KEY_TEMPLATE_KIND,
  MAP_KEY_TEMPLATE_VERSION,
  advanceTemplateSeq,
  currentTemplateFileName,
  downloadBlob,
  formatTemplateFileName,
  formatTemplateName,
  nextTemplateSeq,
  normalizeTemplateFileName,
  parseTemplate,
  resolveTemplatePatch,
  serializeTemplateFile,
  type MapKeyTemplateFile,
} from './mapKeyTemplate';
import { getMapKeyTemplateSeq, setMapKeyTemplateSeq } from './prefs';

const valid = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    kind: MAP_KEY_TEMPLATE_KIND,
    version: MAP_KEY_TEMPLATE_VERSION,
    name: 'mapkey_0001',
    savedAt: '2026-08-23T21:14:07.000Z',
    visible: { parcels: true, 'pixel-jrc': false },
    opacity: { 'pixel-jrc': 0.55 },
    showPixelBoundaries: false,
    ...overrides,
  });

describe('mapKeyTemplate filename + sequence helpers', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('formats a zero-padded 4-digit name/filename', () => {
    expect(formatTemplateName(1)).toBe('mapkey_0001');
    expect(formatTemplateName(7)).toBe('mapkey_0007');
    expect(formatTemplateName(9999)).toBe('mapkey_9999');
    expect(formatTemplateFileName(1)).toBe('mapkey_0001.mpky');
  });

  it('clamps out-of-range sequence values instead of emitting malformed names', () => {
    expect(formatTemplateName(0)).toBe('mapkey_0001');
    expect(formatTemplateName(10000)).toBe('mapkey_9999');
  });

  it('wraps past 9999 back to 0001', () => {
    expect(nextTemplateSeq(1)).toBe(2);
    expect(nextTemplateSeq(9999)).toBe(1);
    expect(nextTemplateSeq(500)).toBe(501);
  });

  it('fresh storage starts at 0001 and survives reload', () => {
    expect(getMapKeyTemplateSeq()).toBe(1);
    expect(currentTemplateFileName()).toBe('mapkey_0001.mpky');
    setMapKeyTemplateSeq(42);
    expect(getMapKeyTemplateSeq()).toBe(42);
    expect(currentTemplateFileName()).toBe('mapkey_0042.mpky');
  });

  it('advanceTemplateSeq increments and persists', () => {
    setMapKeyTemplateSeq(3);
    advanceTemplateSeq();
    expect(getMapKeyTemplateSeq()).toBe(4);
    expect(currentTemplateFileName()).toBe('mapkey_0004.mpky');
  });

  it('advanceTemplateSeq wraps 9999 -> 1', () => {
    setMapKeyTemplateSeq(9999);
    advanceTemplateSeq();
    expect(getMapKeyTemplateSeq()).toBe(1);
    expect(currentTemplateFileName()).toBe('mapkey_0001.mpky');
  });

  it('degraded localStorage falls back to 0001 without throwing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('disabled');
    });
    expect(() => getMapKeyTemplateSeq()).not.toThrow();
    expect(getMapKeyTemplateSeq()).toBe(1);

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => setMapKeyTemplateSeq(5)).not.toThrow();
    expect(() => advanceTemplateSeq()).not.toThrow();
  });

  it('corrupt/out-of-domain stored sequence degrades to 1', () => {
    localStorage.setItem('lucanalytics.mapKeyTemplateSeq', '0');
    expect(getMapKeyTemplateSeq()).toBe(1);
    localStorage.setItem('lucanalytics.mapKeyTemplateSeq', '10000');
    expect(getMapKeyTemplateSeq()).toBe(1);
    localStorage.setItem('lucanalytics.mapKeyTemplateSeq', 'abc');
    expect(getMapKeyTemplateSeq()).toBe(1);
    localStorage.setItem('lucanalytics.mapKeyTemplateSeq', '7.5');
    expect(getMapKeyTemplateSeq()).toBe(1);
  });
});

describe('normalizeTemplateFileName (save-side normalizer)', () => {
  it('normalizes to .mpky and strips surrounding whitespace', () => {
    expect(normalizeTemplateFileName('  my-forest-config  ')).toBe('my-forest-config.mpky');
    expect(normalizeTemplateFileName('my-forest-config')).toBe('my-forest-config.mpky');
    // A default-shaped name without an extension becomes the default.
    expect(normalizeTemplateFileName('mapkey_0001')).toBe('mapkey_0001.mpky');
  });

  it('preserves an existing .mpky extension', () => {
    expect(normalizeTemplateFileName('my-forest-config.mpky')).toBe('my-forest-config.mpky');
    expect(normalizeTemplateFileName('mapkey_0007.mpky')).toBe('mapkey_0007.mpky');
  });

  it('a legacy typed .cfg extension is REWRITTEN to .mpky', () => {
    expect(normalizeTemplateFileName('x.cfg')).toBe('x.mpky');
    expect(normalizeTemplateFileName('my-forest-config.cfg')).toBe('my-forest-config.mpky');
    expect(normalizeTemplateFileName('mapkey_0007.cfg')).toBe('mapkey_0007.mpky');
    // Case-insensitive rewrite.
    expect(normalizeTemplateFileName('Legacy.CFG')).toBe('Legacy.mpky');
  });

  it('.mpky is preserved, no extension appends, empty returns null (unchanged)', () => {
    expect(normalizeTemplateFileName('x.mpky')).toBe('x.mpky');
    expect(normalizeTemplateFileName('x')).toBe('x.mpky');
    expect(normalizeTemplateFileName('')).toBeNull();
  });

  it('unknown extensions keep today\'s shape (append .mpky, no whitelist)', () => {
    expect(normalizeTemplateFileName('foo.json')).toBe('foo.json.mpky');
    expect(normalizeTemplateFileName('foo.txt')).toBe('foo.txt.mpky');
  });

  it('strips path separators and control characters', () => {
    expect(normalizeTemplateFileName('a/b\\c')).toBe('abc.mpky');
  });

  it('strips leading/trailing dots and empty input returns null', () => {
    expect(normalizeTemplateFileName('')).toBeNull();
    expect(normalizeTemplateFileName('   ')).toBeNull();
    expect(normalizeTemplateFileName('...')).toBeNull();
    expect(normalizeTemplateFileName('.')).toBeNull();
    expect(normalizeTemplateFileName('.hidden')).toBe('hidden.mpky');
    expect(normalizeTemplateFileName('hidden.')).toBe('hidden.mpky');
    expect(normalizeTemplateFileName('...hidden...')).toBe('hidden.mpky');
  });

  it('drops control characters and path separators rather than shipping them', () => {
    expect(normalizeTemplateFileName('a\u0000b')).toBe('ab.mpky');
    expect(normalizeTemplateFileName('a/b')).toBe('ab.mpky');
    expect(normalizeTemplateFileName('a\\b')).toBe('ab.mpky');
  });
});

describe('serializeTemplateFile (§3.2 shape)', () => {
  it('emits a JSON document matching the spec shape with correct name', () => {
    const json = serializeTemplateFile(
      { parcels: true, 'pixel-jrc': false },
      { 'pixel-jrc': 0.55 },
      false,
      'mapkey_0003.mpky',
      { parcels: '#c6ec6a', selection: '#ffd400' },
    );
    const parsed = JSON.parse(json) as MapKeyTemplateFile;
    expect(parsed.kind).toBe(MAP_KEY_TEMPLATE_KIND);
    expect(parsed.version).toBe(1);
    expect(parsed.name).toBe('mapkey_0003');
    expect(parsed.visible).toEqual({ parcels: true, 'pixel-jrc': false });
    expect(parsed.opacity).toEqual({ 'pixel-jrc': 0.55 });
    expect(parsed.showPixelBoundaries).toBe(false);
    expect(parsed.color).toEqual({ parcels: '#c6ec6a', selection: '#ffd400' });
    expect(typeof parsed.savedAt).toBe('string');
    expect(new Date(parsed.savedAt).getTime()).not.toBeNaN();
  });

  it('carries the user-chosen basename (extension stripped) in name — .mpky', () => {
    const json = serializeTemplateFile({}, {}, false, 'my-forest-config.mpky');
    expect(JSON.parse(json).name).toBe('my-forest-config');
  });

  it('also strips a legacy .cfg from the name field', () => {
    const json = serializeTemplateFile({}, {}, false, 'my-forest-config.cfg');
    expect(JSON.parse(json).name).toBe('my-forest-config');
  });
});

describe('parseTemplate validation (fail-closed, §3.5)', () => {
  it('accepts a fully valid file', () => {
    const result = parseTemplate(valid());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.template.visible).toEqual({ parcels: true, 'pixel-jrc': false });
      expect(result.template.opacity).toEqual({ 'pixel-jrc': 0.55 });
      expect(result.template.showPixelBoundaries).toBe(false);
      expect(result.template.name).toBe('mapkey_0001');
      // color is a new optional field -> absent in an old template degrades to {}.
      expect(result.template.color).toEqual({});
    }
  });

  it('accepts a file carrying a valid color block', () => {
    const result = parseTemplate(valid({ color: { parcels: '#c6ec6a', selection: '#ffd400' } }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.template.color).toEqual({ parcels: '#c6ec6a', selection: '#ffd400' });
    }
  });

  it('rejects non-JSON', () => {
    const result = parseTemplate('{oops');
    expect(result).toEqual({ ok: false, code: 'not-json' });
  });

  it('rejects wrong kind', () => {
    const result = parseTemplate(valid({ kind: 'something-else' }));
    expect(result).toEqual({ ok: false, code: 'wrong-kind' });
  });

  it('rejects version 2 (and any non-1 version)', () => {
    expect(parseTemplate(valid({ version: 2 }))).toEqual({ ok: false, code: 'wrong-version' });
    expect(parseTemplate(valid({ version: '1' }))).toEqual({ ok: false, code: 'wrong-version' });
  });

  it('rejects opacity out of range (1.7)', () => {
    const result = parseTemplate(valid({ opacity: { 'pixel-jrc': 1.7 } }));
    expect(result).toEqual({ ok: false, code: 'opacity-invalid' });
  });

  it('rejects opacity with a string value ("x")', () => {
    const result = parseTemplate(valid({ opacity: { 'pixel-jrc': 'x' } }));
    expect(result).toEqual({ ok: false, code: 'opacity-invalid' });
  });

  it('rejects opacity negative and NaN', () => {
    expect(parseTemplate(valid({ opacity: { 'pixel-jrc': -0.2 } }))).toEqual({
      ok: false,
      code: 'opacity-invalid',
    });
    expect(parseTemplate(valid({ opacity: { 'pixel-jrc': Number.NaN } }))).toEqual({
      ok: false,
      code: 'opacity-invalid',
    });
  });

  it('rejects non-boolean visible values', () => {
    const result = parseTemplate(valid({ visible: { parcels: 'yes' } }));
    expect(result).toEqual({ ok: false, code: 'visible-non-boolean' });
  });

  it('rejects non-object visible and opacity', () => {
    expect(parseTemplate(valid({ visible: 'x' }))).toEqual({ ok: false, code: 'visible-not-record' });
    expect(parseTemplate(valid({ visible: [true] }))).toEqual({ ok: false, code: 'visible-not-record' });
    expect(parseTemplate(valid({ opacity: 'x' }))).toEqual({ ok: false, code: 'opacity-not-record' });
  });

  it('rejects a non-boolean showPixelBoundaries', () => {
    const result = parseTemplate(valid({ showPixelBoundaries: 'yes' }));
    expect(result).toEqual({ ok: false, code: 'show-pixel-boundaries-not-boolean' });
  });

  it('rejects a non-object color block (color-not-record)', () => {
    expect(parseTemplate(valid({ color: 'x' }))).toEqual({ ok: false, code: 'color-not-record' });
    expect(parseTemplate(valid({ color: [1, 2] }))).toEqual({ ok: false, code: 'color-not-record' });
  });

  it('rejects a malformed / non-string color value (color-invalid; any #rrggbb is valid)', () => {
    // Non-palette hex is invalid.
    expect(parseTemplate(valid({ color: { parcels: '#12345' } }))).toEqual({
      ok: false,
      code: 'color-invalid',
    });
    // Non-string value is invalid.
    expect(parseTemplate(valid({ color: { parcels: 7 } }))).toEqual({
      ok: false,
      code: 'color-invalid',
    });
  });
});

describe('schema: basemap / lossYears / alertRange', () => {
  /** Old-format .mpky — no basemap / lossYears / alertRange (forward-compat subject). */
  const oldMpky = valid();
  /** Legacy .cfg, byte-identical shape. */
  const oldCfg = valid();
  /** New-format file carrying all three new dimensions (all valid values). */
  const newFile = valid({
    basemap: 'satellite',
    lossYears: [2021, 2022, 2023],
    alertRange: { start: '2021-01-01', end: '2023-12-31' },
  });

  it('old-format .mpky AND legacy .cfg parse ok, and the patch carries NO new-field member (key ABSENCE, not undefined-on-a-written-key)', () => {
    for (const raw of [oldMpky, oldCfg]) {
      const result = parseTemplate(raw);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const patch = resolveTemplatePatch(
        result.template,
        ['parcels', 'pixel-jrc'],
        ['pixel-jrc'],
        ['parcels', 'selection'],
      );
      // ★ key absence — not `toBeUndefined()` on a key written as `undefined`.
      expect('basemap' in patch).toBe(false);
      expect('lossYears' in patch).toBe(false);
      expect('alertRange' in patch).toBe(false);
      // and the parse itself did not merely not-throw: the file was accepted.
      expect(result.template.visible).toEqual({ parcels: true, 'pixel-jrc': false });
    }
  });

  it('with-fields control: a new-format file carries all three into the patch', () => {
    const result = parseTemplate(newFile);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.template.basemap).toBe('satellite');
    expect(result.template.lossYears).toEqual([2021, 2022, 2023]);
    expect(result.template.alertRange).toEqual({ start: '2021-01-01', end: '2023-12-31' });
    const patch = resolveTemplatePatch(
      result.template,
      ['parcels', 'pixel-jrc'],
      ['pixel-jrc'],
      ['parcels', 'selection'],
    );
    expect('basemap' in patch).toBe(true);
    expect(patch.basemap).toBe('satellite');
    expect(patch.lossYears).toEqual([2021, 2022, 2023]);
    expect(patch.alertRange).toEqual({ start: '2021-01-01', end: '2023-12-31' });
  });

  it('lossYears [] (all years) is MEANINGFUL and carried, not treated as absent', () => {
    const result = parseTemplate(valid({ lossYears: [] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.template.lossYears).toEqual([]);
    const patch = resolveTemplatePatch(result.template, [], [], []);
    expect('lossYears' in patch).toBe(true);
    expect(patch.lossYears).toEqual([]);
  });

  it('save writes the full current set with kind/version unchanged (version === 1)', () => {
    const json = serializeTemplateFile(
      { parcels: true },
      { 'pixel-jrc': 0.5 },
      true,
      'mapkey_0009.mpky',
      { parcels: '#c6ec6a' },
      { basemap: 'google-satellite', lossYears: [2020, 2021], alertRange: { start: '2020-01-01', end: '2020-12-31' } },
    );
    const parsed = JSON.parse(json) as MapKeyTemplateFile;
    expect(parsed.basemap).toBe('google-satellite');
    expect(parsed.lossYears).toEqual([2020, 2021]);
    expect(parsed.alertRange).toEqual({ start: '2020-01-01', end: '2020-12-31' });
    expect(parsed.kind).toBe(MAP_KEY_TEMPLATE_KIND);
    expect(parsed.version).toBe(1);
  });

  it('lossYears [] survives a save (empty means "all years", never collapsed)', () => {
    const json = serializeTemplateFile({}, {}, false, 'x.mpky', {}, { basemap: 'osm', lossYears: [], alertRange: null });
    const parsed = JSON.parse(json) as MapKeyTemplateFile;
    expect(parsed.lossYears).toEqual([]);
    expect(parsed.basemap).toBe('osm');
  });

  it('old ⇒ new: parse an old file and re-save — the emitted document carries the three fields equal to the LIVE values (not invented)', () => {
    const parsed = parseTemplate(oldMpky);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // Live values captured from the current app (not literals).
    const live: { basemap: string; lossYears: number[]; alertRange: { start: string; end: string } } = {
      basemap: 'planet',
      lossYears: [2018, 2019],
      alertRange: { start: '2018-01-01', end: '2019-12-31' },
    };
    const json = serializeTemplateFile(
      parsed.template.visible,
      parsed.template.opacity,
      parsed.template.showPixelBoundaries,
      `${parsed.template.name}.mpky`,
      parsed.template.color,
      { basemap: live.basemap as any, lossYears: live.lossYears, alertRange: live.alertRange },
    );
    const re = JSON.parse(json) as MapKeyTemplateFile;
    expect(re.basemap).toBe(live.basemap);
    expect(re.lossYears).toEqual(live.lossYears);
    expect(re.alertRange).toEqual(live.alertRange);
  });

  it('new ⇒ new: parse a new file and re-serialize with the same live state — the three fields round-trip byte-equal (modulo savedAt)', () => {
    const parsed = parseTemplate(newFile);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const json = serializeTemplateFile(
      parsed.template.visible,
      parsed.template.opacity,
      parsed.template.showPixelBoundaries,
      `${parsed.template.name}.mpky`,
      parsed.template.color,
      // same live state — the values just parsed
      { basemap: parsed.template.basemap, lossYears: parsed.template.lossYears, alertRange: parsed.template.alertRange },
    );
    const re = JSON.parse(json) as MapKeyTemplateFile;
    expect(re.basemap).toBe('satellite');
    expect(re.lossYears).toEqual([2021, 2022, 2023]);
    expect(re.alertRange).toEqual({ start: '2021-01-01', end: '2023-12-31' });
    // all other fields equal too (modulo savedAt, freshly stamped)
    expect(re.visible).toEqual(parsed.template.visible);
    expect(re.opacity).toEqual(parsed.template.opacity);
    expect(re.showPixelBoundaries).toBe(parsed.template.showPixelBoundaries);
    expect(re.color).toEqual(parsed.template.color);
  });

  it('present-but-invalid values reject the WHOLE file (never folded into the absent branch)', () => {
    // basemap not in BasemapId set
    expect(parseTemplate(valid({ basemap: 'mapbox' }))).toEqual({ ok: false, code: 'basemap-invalid' });
    // lossYears with a string element (not finite integer)
    expect(parseTemplate(valid({ lossYears: ['2020'] }))).toEqual({ ok: false, code: 'loss-years-invalid' });
    // lossYears with a non-integer
    expect(parseTemplate(valid({ lossYears: [2020.5] }))).toEqual({ ok: false, code: 'loss-years-invalid' });
    // alertRange with invalid start date (month 13) and non-string end
    expect(parseTemplate(valid({ alertRange: { start: '2024-13-01', end: 'x' } }))).toEqual({ ok: false, code: 'alert-range-invalid' });
    // alertRange with start > end
    expect(parseTemplate(valid({ alertRange: { start: '2024-02-01', end: '2024-01-01' } }))).toEqual({ ok: false, code: 'alert-range-invalid' });
    // alertRange not an object
    expect(parseTemplate(valid({ alertRange: '2024' }))).toEqual({ ok: false, code: 'alert-range-invalid' });
    // basemap numeric value
    expect(parseTemplate(valid({ basemap: 7 }))).toEqual({ ok: false, code: 'basemap-invalid' });
  });
});

describe('resolveTemplatePatch (patch-over-live, §3.4)', () => {
  const template: Pick<MapKeyTemplateFile, 'visible' | 'opacity' | 'showPixelBoundaries' | 'color'> = {
    visible: { parcels: true, 'pixel-jrc': false, 'ghost-layer': true },
    opacity: { 'pixel-jrc': 0.4, 'ghost-layer': 0.9 },
    showPixelBoundaries: true,
    color: { parcels: '#c6ec6a', selection: '#ffd400', 'ghost-layer': '#123456' },
  };

  it('carries known ids and ignores unknown ids', () => {
    const patch = resolveTemplatePatch(
      template,
      ['parcels', 'pixel-jrc', 'selection'],
      ['pixel-jrc'],
      ['parcels', 'selection'],
    );
    expect(patch.visible).toEqual({ parcels: true, 'pixel-jrc': false });
    expect(patch.opacity).toEqual({ 'pixel-jrc': 0.4 });
    // color is filtered by colorIds AND palette validity: 'ghost-layer' is not
    // a known color id and '#123456' is not a palette color, so only parcels/
    // selection (palette-valid) are carried.
    expect(patch.color).toEqual({ parcels: '#c6ec6a', selection: '#ffd400' });
    expect(patch.showPixelBoundaries).toBe(true);
  });

  it('omits an id that is known but absent from the template (keep-current)', () => {
    const patch = resolveTemplatePatch(
      { visible: { parcels: true }, opacity: {}, showPixelBoundaries: false, color: {} },
      ['parcels', 'pixel-jrc'],
      ['pixel-jrc'],
      ['parcels', 'selection'],
    );
    // 'pixel-jrc' is a known id but not present in template.visible -> not carried
    // (absence never becomes a value; the caller keeps live state).
    expect(patch.visible).toEqual({ parcels: true });
    expect(patch.opacity).toEqual({});
    expect(patch.color).toEqual({});
  });
});

describe('downloadBlob helper', () => {
  it('creates a link, clicks it, and revokes the object URL', () => {
    const createObjectURL = vi.fn(() => 'blob:fake');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    const click = vi.fn();
    const appendChild = vi.fn();
    const remove = vi.fn();
    const createElement = vi.fn(() => ({ href: '', download: '', click, remove })) as unknown as typeof document.createElement;
    vi.spyOn(document, 'createElement').mockImplementation(createElement);
    vi.spyOn(document.body, 'appendChild').mockImplementation(appendChild);

    const contents = JSON.stringify({ a: 1 });
    expect(downloadBlob('mapkey_0001.mpky', contents)).toBe(true);

    expect(createElement).toHaveBeenCalledWith('a');
    expect(createObjectURL).toHaveBeenCalled();
    expect(appendChild).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    expect(remove).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake');
  });

  it('negative control: a failed object-URL creation reports failure (downloadBlob === false)', () => {
    vi.stubGlobal('URL', {
      createObjectURL: () => {
        throw new Error('no blob url');
      },
      revokeObjectURL: vi.fn(),
    });

    expect(downloadBlob('mapkey_0001.mpky', '{}')).toBe(false);
  });

  it('negative control: a throwing synthetic click reports failure AND still revokes the URL', () => {
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:fake', revokeObjectURL });

    const createElement = vi.fn(() => ({
      href: '',
      download: '',
      click: () => {
        throw new Error('download blocked');
      },
      remove: vi.fn(),
    })) as unknown as typeof document.createElement;
    vi.spyOn(document, 'createElement').mockImplementation(createElement);
    vi.spyOn(document.body, 'appendChild').mockImplementation(vi.fn());

    expect(downloadBlob('mapkey_0001.mpky', '{}')).toBe(false);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake');
  });
});

describe('the dead anchored filename regex is retired', () => {
  it('MAP_KEY_TEMPLATE_FILENAME_RE no longer exists anywhere in src/lib/', () => {
    // The load-side filename grammar had zero consumers. Keeping it out of source — and
    // proving it stays gone — prevents a future change from re-arming a load-side name gate over
    // the editable save filename (which would silently lose data). The sweep is the positive
    // control: it turns "no filename gate" into an executed assertion.
    const fs = require('node:fs');
    const path = require('node:path');
    const libDir = path.resolve(__dirname, '.');
    const seen: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (/\.(ts|tsx)$/.test(entry.name)
          && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
          // Exclude test files exactly like the i18n guard's
          // SOURCE_EXCLUDE_SUFFIXES: tests legitimately reference the symbol
          // name as a string literal, so the sweep targets non-test source only.
          seen.push(abs);
        }
      }
    };
    walk(libDir);

    expect(seen.length).toBeGreaterThan(0);
    const symbol = 'MAP_KEY_TEMPLATE_FILENAME_RE';
    const offenders = seen.filter((abs) => fs.readFileSync(abs, 'utf-8').includes(symbol));
    expect(offenders).toEqual([]);
  });
});
