// SPDX-License-Identifier: Apache-2.0
//
// A saved configuration also carries the imagery period, tagged with its granularity, and the map zoom.
// Compatibility rule: ABSENT means unchanged and is never written as a key; PRESENT-but-malformed rejects the whole file.

import { describe, expect, it } from 'vitest';
import {
  MAP_KEY_TEMPLATE_KIND,
  MAP_KEY_TEMPLATE_VERSION,
  parseTemplate,
  resolveTemplatePatch,
  serializeTemplateFile,
  type MapKeyTemplateFile,
} from './mapKeyTemplate';

const valid = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    kind: MAP_KEY_TEMPLATE_KIND,
    version: MAP_KEY_TEMPLATE_VERSION,
    name: 'mapkey_0001',
    savedAt: '2026-09-11T19:00:00.000Z',
    visible: { parcels: true },
    opacity: {},
    showPixelBoundaries: false,
    ...overrides,
  });

function parsed(raw: string) {
  const r = parseTemplate(raw);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  if (!r.ok) throw new Error('unreachable');
  return { template: r.template, patch: resolveTemplatePatch(r.template, ['parcels'], [], ['parcels']) };
}

describe('a configuration carries the imagery period and the zoom', () => {
  it('a file without them parses, and neither key exists on the template or the patch (absent = unchanged)', () => {
    const { template, patch } = parsed(valid());
    expect('imagery' in template).toBe(false);
    expect('zoom' in template).toBe(false);
    expect('imagery' in patch).toBe(false);
    expect('zoom' in patch).toBe(false);
  });

  it('carries a month, a year and a day period with their granularity, and the zoom, into the patch', () => {
    for (const imagery of [
      { granularity: 'month', value: '2024-03' },
      { granularity: 'year', value: '2020' },
      { granularity: 'day', value: '2025-02-28' },
    ]) {
      const { template, patch } = parsed(valid({ imagery, zoom: 13 }));
      expect(template.imagery).toEqual(imagery);
      expect(patch.imagery).toEqual(imagery);
      expect(patch.zoom).toBe(13);
    }
  });

  it('a fractional zoom is kept (the map clamps and snaps; the file records what was viewed)', () => {
    expect(parsed(valid({ zoom: 11.5 })).patch.zoom).toBe(11.5);
  });

  it('present-but-malformed values reject the WHOLE file', () => {
    const bad = (overrides: Record<string, unknown>) => parseTemplate(valid(overrides));
    expect(bad({ imagery: { granularity: 'month', value: '2024' } })).toEqual({ ok: false, code: 'imagery-invalid' });
    expect(bad({ imagery: { granularity: 'month', value: '2024-13' } })).toEqual({ ok: false, code: 'imagery-invalid' });
    expect(bad({ imagery: { granularity: 'year', value: '2024-03' } })).toEqual({ ok: false, code: 'imagery-invalid' });
    expect(bad({ imagery: { granularity: 'day', value: '2025-02-30' } })).toEqual({ ok: false, code: 'imagery-invalid' });
    expect(bad({ imagery: { granularity: 'week', value: '2024-03' } })).toEqual({ ok: false, code: 'imagery-invalid' });
    expect(bad({ imagery: '2024-03' })).toEqual({ ok: false, code: 'imagery-invalid' });
    expect(bad({ zoom: -1 })).toEqual({ ok: false, code: 'zoom-invalid' });
    expect(bad({ zoom: '12' })).toEqual({ ok: false, code: 'zoom-invalid' });
    expect(bad({ zoom: null })).toEqual({ ok: false, code: 'zoom-invalid' });
  });

  it('a save writes them when the mount resolved them, and omits both keys when it did not', () => {
    const withBoth = JSON.parse(serializeTemplateFile({}, {}, false, 'a.mpky', {}, {
      basemap: 'planet', imagery: { granularity: 'month', value: '2023-07' }, zoom: 9,
    })) as MapKeyTemplateFile;
    expect(withBoth.imagery).toEqual({ granularity: 'month', value: '2023-07' });
    expect(withBoth.zoom).toBe(9);
    const without = JSON.parse(serializeTemplateFile({}, {}, false, 'b.mpky', {}, { basemap: 'osm', imagery: undefined, zoom: undefined }));
    expect('imagery' in without).toBe(false);
    expect('zoom' in without).toBe(false);
  });

  it('round-trips: parse, save with the parsed values, parse again', () => {
    const first = parsed(valid({ imagery: { granularity: 'year', value: '2019' }, zoom: 14 })).template;
    const json = serializeTemplateFile(first.visible, first.opacity, first.showPixelBoundaries, 'c.mpky', first.color ?? {}, {
      imagery: first.imagery, zoom: first.zoom,
    });
    const again = parsed(json).template;
    expect(again.imagery).toEqual({ granularity: 'year', value: '2019' });
    expect(again.zoom).toBe(14);
  });
});

describe('a configuration saved in swipe comparison carries the second date', () => {
  it('imageryB is absent unless written, and carries through parse and patch when present with the same granularity as imagery', () => {
    const { template, patch } = parsed(valid({ imagery: { granularity: 'month', value: '2023-06' } }));
    expect('imageryB' in template).toBe(false);
    expect('imageryB' in patch).toBe(false);
    const two = parsed(valid({ imagery: { granularity: 'month', value: '2023-06' }, imageryB: { granularity: 'month', value: '2024-06' } }));
    expect(two.template.imageryB).toEqual({ granularity: 'month', value: '2024-06' });
    expect(two.patch.imageryB).toEqual({ granularity: 'month', value: '2024-06' });
  });

  it('a second date without a first, a granularity mismatch, or a malformed value rejects the WHOLE file', () => {
    const bad = (overrides: Record<string, unknown>) => parseTemplate(valid(overrides));
    expect(bad({ imageryB: { granularity: 'month', value: '2024-06' } })).toEqual({ ok: false, code: 'imagery-invalid' });
    expect(bad({ imagery: { granularity: 'month', value: '2023-06' }, imageryB: { granularity: 'year', value: '2024' } })).toEqual({ ok: false, code: 'imagery-invalid' });
    expect(bad({ imagery: { granularity: 'day', value: '2023-06-01' }, imageryB: { granularity: 'day', value: '2024-02-30' } })).toEqual({ ok: false, code: 'imagery-invalid' });
  });

  it('a save writes imageryB only beside imagery, and a round-trip keeps both', () => {
    const json = serializeTemplateFile({}, {}, false, 'd.mpky', {}, {
      basemap: 'planet', imagery: { granularity: 'month', value: '2023-06' }, imageryB: { granularity: 'month', value: '2024-06' },
    });
    const again = parsed(json).template;
    expect(again.imagery).toEqual({ granularity: 'month', value: '2023-06' });
    expect(again.imageryB).toEqual({ granularity: 'month', value: '2024-06' });
    const orphan = JSON.parse(serializeTemplateFile({}, {}, false, 'e.mpky', {}, { basemap: 'planet', imageryB: { granularity: 'month', value: '2024-06' } }));
    expect('imageryB' in orphan).toBe(false);
  });
});
