// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import { captureGroupPairs, type GroupCaptureDeps } from './pdfGroupCapture';
import type { ReadinessSources } from './captureWait';
import type { PdfCaptureResult } from './pdfCapture';

const pair = (tag: string) => ({ left: tag, right: tag, scale: 1, legend: null }) as unknown as PdfCaptureResult;

function harness(over: Partial<GroupCaptureDeps> = {}) {
  const calls: string[] = [];
  const deps: GroupCaptureDeps = {
    shownGroup: 'post2020_alerts',
    setShownGroup: (g) => calls.push(`switch:${g}`),
    wait: async () => (calls.push('wait'), true),
    capture: async (o) => {
      o.readLegend();
      calls.push('capture');
      return pair(String(calls.length));
    },
    readLegendFor: (g) => (calls.push(`legend:${g}`), null),
    ...over,
  };
  return { calls, deps };
}

describe('captureGroupPairs', () => {
  it('per group: switch (if needed) -> wait -> capture, then restores the shown group', async () => {
    const { calls, deps } = harness();
    const out = await captureGroupPairs(['post2020_alerts', 'ef'], deps);
    expect(Object.keys(out ?? {})).toEqual(['post2020_alerts', 'ef']);
    expect(calls).toEqual([
      'wait', 'legend:post2020_alerts', 'capture',
      'switch:ef', 'wait', 'legend:ef', 'capture',
      'switch:post2020_alerts',
    ]);
  });

  it('restores the shown group when a capture throws', async () => {
    const { calls, deps } = harness({ capture: async () => { throw new Error('boom'); } });
    await expect(captureGroupPairs(['ef'], deps)).rejects.toThrow('boom');
    expect(calls).toEqual(['switch:ef', 'wait', 'switch:post2020_alerts']);
  });

  it('a refused wait or a null pair is null (nothing composed), and the group is restored', async () => {
    const a = harness({ wait: async () => false });
    expect(await captureGroupPairs(['post2020_alerts', 'ef'], a.deps)).toBeNull();
    const b = harness({ capture: async () => null });
    expect(await captureGroupPairs(['ef'], b.deps)).toBeNull();
    expect(b.calls.at(-1)).toBe('switch:post2020_alerts');
  });

  it('the drawer closing (live false) stops before the capture', async () => {
    let live = true;
    const { calls, deps } = harness({ live: () => live, wait: async () => { calls.push('wait'); live = false; return true; } });
    expect(await captureGroupPairs(['post2020_alerts'], deps)).toBeNull();
    expect(calls).not.toContain('capture');
  });

  it('after a switch, wait is not called until a non-READY analysis record is observed; a READY epoch change does not count', async () => {
    let analysis: ReadinessSources['analysis'] = 'READY';
    const listeners = new Set<() => void>();
    const readiness = {
      readReadiness: () => ({ analysis }) as ReadinessSources,
      subscribeReadiness: (cb: () => void) => (listeners.add(cb), () => listeners.delete(cb)),
    };
    const notify = () => [...listeners].forEach((l) => l());
    const { calls, deps } = harness({ readiness, switchBudgetMs: 5_000 });
    const done = captureGroupPairs(['ef'], deps);
    await vi.waitFor(() => expect(calls).toContain('switch:ef'));
    // The previous group's READY record changes (a tile epoch) while still READY: not the switch.
    notify();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).not.toContain('wait');
    // The switched map commits pending, then becomes ready.
    analysis = 'PENDING';
    notify();
    await vi.waitFor(() => expect(calls).toContain('wait'));
    analysis = 'READY';
    notify();
    expect(await done).not.toBeNull();
  });

  it('a switch whose pending commit never arrives is refused (fail-closed)', async () => {
    const readiness = {
      readReadiness: () => ({ analysis: 'READY' }) as ReadinessSources,
      subscribeReadiness: () => () => {},
    };
    const { calls, deps } = harness({ readiness, switchBudgetMs: 10 });
    expect(await captureGroupPairs(['ef'], deps)).toBeNull();
    expect(calls).not.toContain('wait');
    expect(calls.at(-1)).toBe('switch:post2020_alerts');
  });
});
