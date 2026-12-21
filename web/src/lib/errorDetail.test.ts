// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { describeThrown, type ThrownDetail } from './errorDetail';

describe('describeThrown (never reads .stack)', () => {
  it('Error → { name, message }; a distinctive .stack value appears in NEITHER field', () => {
    const err = new Error('boom-msg');
    err.name = 'BoomError';
    // A deliberately distinctive stack — if describeThrown ever read .stack, this
    // marker would leak into name or message and the assertion would fail.
    Object.defineProperty(err, 'stack', {
      value: 'STACK_MARKER_XYZ\n at boomFn (file:///x/src/boom.ts:1:1)',
      configurable: true,
      writable: true,
    });

    const d = describeThrown(err);
    expect(d.name).toBe('BoomError');
    expect(d.message).toBe('boom-msg');
    expect(d.name).not.toContain('STACK_MARKER_XYZ');
    expect(d.message).not.toContain('STACK_MARKER_XYZ');
  });

  it('Error subclass preserves the subclass name', () => {
    class RangeBoomError extends Error {
      constructor() {
        super('range blew up');
        this.name = 'RangeBoomError';
      }
    }
    const d = describeThrown(new RangeBoomError());
    expect(d.name).toBe('RangeBoomError');
    expect(d.message).toBe('range blew up');
  });

  it('non-Error throwables → stable type-tag name + String fallback message, never throws', () => {
    expect(describeThrown('plain string cause')).toEqual({
      name: 'string',
      message: 'plain string cause',
    });
    expect(describeThrown(42)).toEqual({ name: 'number', message: '42' });
    expect(describeThrown(null)).toEqual({ name: 'null', message: 'null' });
    expect(describeThrown(undefined)).toEqual({ name: 'undefined', message: 'undefined' });
    expect(describeThrown({ what: 1 })).toEqual({ name: 'object', message: '[object Object]' });
    expect(describeThrown([1, 2])).toEqual({ name: 'array', message: '1,2' });
    expect(describeThrown(true)).toEqual({ name: 'boolean', message: 'true' });
  });
});

describe('describeThrown — totality (never throws, even on hostile throwables)', () => {
  it('Object.create(null) → stable description, does NOT throw', () => {
    const hostile = Object.create(null);
    let result: ThrownDetail | undefined;
    expect(() => {
      result = describeThrown(hostile);
    }).not.toThrow();
    // `String(Object.create(null))` throws; describeThrown must be total, so the name
    // stays the runtime type tag and the message is a stable non-throwing fallback.
    expect(result!.name).toBe('object');
    expect(result!.message).toBeTypeOf('string');
  });

  it('a throwable whose toString / Symbol.toPrimitive throws → does NOT throw, returns stable description', () => {
    const throwingToString = {
      toString() {
        throw new Error('toString exploded');
      },
    };
    const throwingToPrimitive = {
      [Symbol.toPrimitive]() {
        throw new Error('toPrimitive exploded');
      },
    };
    let r1: ThrownDetail | undefined;
    let r2: ThrownDetail | undefined;
    expect(() => {
      r1 = describeThrown(throwingToString);
    }).not.toThrow();
    expect(() => {
      r2 = describeThrown(throwingToPrimitive);
    }).not.toThrow();
    expect(r1!.name).toBe('object');
    expect(r1!.message).toBeTypeOf('string');
    expect(r2!.name).toBe('object');
    expect(r2!.message).toBeTypeOf('string');
  });
});
