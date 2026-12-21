// SPDX-License-Identifier: Apache-2.0

// The layout-vs-passive discriminator for the focus-return effect.
//
// It observes WHICH HOOK REGISTERED THE EFFECT, not WHEN the effect ran — a
// time-window observation cannot separate the two implementations because
// react-dom@18.3.1 flushes passive effects synchronously on every discrete
// commit (cjs/react-dom.development.js:26973). Hook-phase instrumentation is
// immune to flush timing entirely.
//
// Implementing the effect via useEffect yields ['passive']; useLayoutEffect yields ['layout'].
// `'none'` records a focus call made from outside any effect (an updater, an event handler), which
// must be distinguishable from both.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SHEET_IDS, SheetHost, tabIdFor, useSheetHost, type SheetId } from './sheetHost';

// vi.mock factories are hoisted, so `phase` must be declared with vi.hoisted —
// otherwise the factory closes over a TDZ binding and the suite fails at import.
const { phase } = vi.hoisted(() => ({ phase: [] as string[] }));

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  const wrap = (hook: typeof actual.useLayoutEffect, tag: string) =>
    (fn: React.EffectCallback, deps?: React.DependencyList) =>
      hook(
        () => {
          phase.push(tag);
          try {
            return fn();
          } finally {
            phase.pop();
          }
        },
        deps,
      );
  return {
    ...actual,
    useLayoutEffect: wrap(actual.useLayoutEffect, 'layout'),
    useEffect: wrap(actual.useEffect, 'passive'),
  };
});

/** Same minimal owning surface as the sibling witness file. */
const TestOwner: React.FC<{ initialSheet?: SheetId | null }> = ({ initialSheet = null }) => {
  const { activeSheet, panelId, onSheetChange, tabRefs } = useSheetHost(initialSheet);
  return (
    <div>
      <div role="tablist">
        {SHEET_IDS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={tabIdFor(panelId, id)}
            aria-selected={activeSheet === id}
            aria-controls={activeSheet === id ? panelId : undefined}
            ref={(el) => {
              tabRefs.current[id] = el;
            }}
            onClick={() => onSheetChange(activeSheet === id ? null : id)}
          >
            {id}
          </button>
        ))}
      </div>
      <SheetHost activeSheet={activeSheet} panelId={panelId} onSheetChange={onSheetChange}>
        {activeSheet && <div data-testid="sheet-content">{activeSheet}</div>}
      </SheetHost>
    </div>
  );
};

describe('the focus call is registered via useLayoutEffect', () => {
  const seen: string[] = [];

  beforeEach(() => {
    seen.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('drives the real close path and records the hook phase active at the focus call', async () => {
    const user = userEvent.setup();
    // The spy is scoped to the EFFECT window: it records only a focus call made
    // while an effect callback is on the stack. user.click's own focus on the
    // close button happens outside any effect and is deliberately ignored
    // (a global spy would otherwise yield ['none','layout'] on correct code).
    // Dropping the 'none' class does not cost this check its property: updater /
    // event-handler focus is covered by the StrictMode single-call test in
    // sheetHost.test.tsx, and `toEqual` still fails on an empty array (a build with no
    // effect-registered focus at all fails, not vacuously passes).
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      const active = phase[phase.length - 1];
      if (active) seen.push(active);
    });

    render(<TestOwner initialSheet="layers" />);
    await user.click(screen.getByTestId('sheet-close'));

    // Passes under useLayoutEffect; useEffect would yield ['passive'].
    expect(seen).toEqual(['layout']);
  });
});
