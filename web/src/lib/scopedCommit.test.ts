// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  commitIfCurrent,
  isCurrent,
  makeGate,
  nextRequestId,
  type MutableRefLike,
} from './scopedCommit';

describe('scopedCommit', () => {
  it('commits when request is live and current', () => {
    const active: MutableRefLike<number> = { current: 0 };
    const live: MutableRefLike<boolean> = { current: true };
    const gate = makeGate(active, live);
    const requestId = nextRequestId(active);
    const commit = vi.fn();

    expect(commitIfCurrent(gate, requestId, 'ok', commit)).toBe(true);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith('ok');
  });

  it('drops commits when request id is superseded', () => {
    const active: MutableRefLike<number> = { current: 0 };
    const live: MutableRefLike<boolean> = { current: true };
    const gate = makeGate(active, live);
    const staleId = nextRequestId(active);
    nextRequestId(active);

    const commit = vi.fn();
    expect(commitIfCurrent(gate, staleId, 'stale', commit)).toBe(false);
    expect(commit).not.toHaveBeenCalled();
  });

  it('drops commits when component is no longer live', () => {
    const active: MutableRefLike<number> = { current: 0 };
    const live: MutableRefLike<boolean> = { current: true };
    const gate = makeGate(active, live);
    const requestId = nextRequestId(active);
    live.current = false;

    const commit = vi.fn();
    expect(commitIfCurrent(gate, requestId, 'value', commit)).toBe(false);
    expect(commit).not.toHaveBeenCalled();
  });

  it('evaluates gate at commit time, not gate-creation time', () => {
    const active: MutableRefLike<number> = { current: 0 };
    const live: MutableRefLike<boolean> = { current: true };
    const gate = makeGate(active, live);
    const requestId = nextRequestId(active);

    expect(isCurrent(gate, requestId)).toBe(true);
    nextRequestId(active);

    const commit = vi.fn();
    expect(commitIfCurrent(gate, requestId, 42, commit)).toBe(false);
    expect(commit).not.toHaveBeenCalled();
  });

  it('propagates commit exceptions', () => {
    const active: MutableRefLike<number> = { current: 0 };
    const live: MutableRefLike<boolean> = { current: true };
    const gate = makeGate(active, live);
    const requestId = nextRequestId(active);

    expect(() =>
      commitIfCurrent(gate, requestId, 'boom', () => {
        throw new Error('commit failed');
      }),
    ).toThrow('commit failed');
  });

  it('keeps separate gates isolated', () => {
    const activeA: MutableRefLike<number> = { current: 0 };
    const liveA: MutableRefLike<boolean> = { current: true };
    const gateA = makeGate(activeA, liveA);

    const activeB: MutableRefLike<number> = { current: 0 };
    const liveB: MutableRefLike<boolean> = { current: true };
    const gateB = makeGate(activeB, liveB);

    const aId = nextRequestId(activeA);
    const bId = nextRequestId(activeB);
    nextRequestId(activeA);

    const commitA = vi.fn();
    const commitB = vi.fn();

    expect(commitIfCurrent(gateA, aId, 'A', commitA)).toBe(false);
    expect(commitIfCurrent(gateB, bId, 'B', commitB)).toBe(true);
    expect(commitA).not.toHaveBeenCalled();
    expect(commitB).toHaveBeenCalledTimes(1);
    expect(commitB).toHaveBeenCalledWith('B');
  });

  it('nextRequestId is strictly increasing and mutates only the passed ref', () => {
    const refA: MutableRefLike<number> = { current: 0 };
    const refB: MutableRefLike<number> = { current: 7 };

    expect(nextRequestId(refA)).toBe(1);
    expect(nextRequestId(refA)).toBe(2);
    expect(refA.current).toBe(2);
    expect(refB.current).toBe(7);
  });

  it('is a pure module with no react/date/random coupling', () => {
    const src = readFileSync(resolve(__dirname, './scopedCommit.ts'), 'utf-8');
    expect(src).not.toMatch(/from ['"]react['"]/);
    expect(src).not.toContain('Math.random');
    expect(src).not.toContain('new Date(');
  });
});
