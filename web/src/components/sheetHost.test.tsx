// SPDX-License-Identifier: Apache-2.0

// Witnesses for the sheet host: close control construction, operability and accessible name; focus return to the
// invoking tab; no focus loss to document.body; id wiring between tabs and panels. The layout-vs-passive effect check
// lives in sheetHost.focus.test.tsx because it mocks `react` itself and must be isolated.
//
// Lane: jsdom (@testing-library/react + user-event + I18nextProvider).

import React from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import i18n from '../lib/i18n';
import { SHEET_IDS, SheetHost, tabIdFor, useSheetHost, type SheetId } from './sheetHost';

/** A minimal owning surface exercising the real focus-return mechanism,
 *  with the six tabs (role=tab, tabRefs, aria-controls). */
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

// The focus-return tests spy on HTMLElement.prototype.focus with mockImplementation;
// the harness config does not auto-restore mocks, so a leak into later tests
// would suppress real focus. Restore between tests.
afterEach(() => {
  vi.restoreAllMocks();
});

describe('sheet host — close control', () => {
  // Count and construction — exactly one native <button type="button">.
  it('exactly one close control, a native <button type="button">', () => {
    render(<TestOwner initialSheet="layers" />);
    const panel = screen.getByRole('tabpanel');
    expect(panel.querySelectorAll('[data-close]')).toHaveLength(1);
    const control = panel.querySelector('[data-close]')!;
    expect(control.tagName).toBe('BUTTON');
    expect((control as HTMLButtonElement).type).toBe('button');
  });

  // Operability — the sheet closes on Enter and on Space.
  it('the sheet closes on Enter', async () => {
    const user = userEvent.setup();
    render(<TestOwner initialSheet="layers" />);
    screen.getByTestId('sheet-close').focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('tabpanel')).toBeNull();
  });

  it('the sheet closes on Space', async () => {
    const user = userEvent.setup();
    render(<TestOwner initialSheet="layers" />);
    screen.getByTestId('sheet-close').focus();
    await user.keyboard(' ');
    expect(screen.queryByRole('tabpanel')).toBeNull();
  });

  // Accessible name is exactly the localized common.actions.close value,
  // asserted under en AND fr.
  it('accessible name is localized common.actions.close under en', () => {
    render(<TestOwner initialSheet="layers" />);
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('accessible name is localized common.actions.close under fr', () => {
    const frI18n = i18n.cloneInstance({ lng: 'fr' });
    render(
      <I18nextProvider i18n={frI18n}>
        <TestOwner initialSheet="layers" />
      </I18nextProvider>,
    );
    expect(screen.getByRole('button', { name: 'Fermer' })).toBeTruthy();
  });

  // Activating the close control does exactly one onSheetChange(null)
  // and changes nothing else.
  it('close invokes onSheetChange(null) exactly once and nothing else', async () => {
    const user = userEvent.setup();
    const onSheetChange = vi.fn();
    const onToggle = vi.fn();
    const onOpacityChange = vi.fn();
    render(
      <SheetHost activeSheet="layers" panelId="p1" onSheetChange={onSheetChange}>
        <button type="button" onClick={onToggle}>
          content
        </button>
      </SheetHost>,
    );
    await user.click(screen.getByTestId('sheet-close'));
    expect(onSheetChange).toHaveBeenCalledTimes(1);
    expect(onSheetChange).toHaveBeenCalledWith(null);
    expect(onToggle).not.toHaveBeenCalled();
    expect(onOpacityChange).not.toHaveBeenCalled();
  });
});

describe('sheet host — focus disposition', () => {
  // Closing with focus inside the panel returns focus to the invoking tab.
  it('focus ends on the invoking tab after an in-panel close', async () => {
    const user = userEvent.setup();
    render(<TestOwner initialSheet="layers" />);
    const close = screen.getByTestId('sheet-close');
    close.focus();
    expect(document.activeElement).toBe(close);
    await user.click(close);
    expect(document.activeElement?.getAttribute('role')).toBe('tab');
    expect(document.activeElement?.textContent).toBe('layers');
  });

  // Keyboard-trap check: focus never falls to document.body.
  it('after any close focus is not lost to document.body', async () => {
    const user = userEvent.setup();
    render(<TestOwner initialSheet="layers" />);
    screen.getByTestId('sheet-close').focus();
    await user.click(screen.getByTestId('sheet-close'));
    expect(document.activeElement).not.toBe(document.body);
  });

  // Under StrictMode the focus-return call runs exactly once for a
  // single close. The spy is scoped to the TAB focus (the focus
  // return): the global HTMLElement.focus spy would also count user.click's
  // own focus on the close button, which is outside the effect and irrelevant
  // to the replay half. A `.focus()` inside a state updater would double-fire
  // here (StrictMode invokes updaters twice) and this assertion would fail.
  it('the focus-return runs exactly once for a single close under StrictMode', async () => {
    const user = userEvent.setup();
    const tabFocus = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('role') === 'tab') tabFocus();
    });
    render(
      <React.StrictMode>
        <TestOwner initialSheet="layers" />
      </React.StrictMode>,
    );
    tabFocus.mockClear();
    await user.click(screen.getByTestId('sheet-close'));
    expect(tabFocus).toHaveBeenCalledTimes(1);
  });

  // No focus move into the panel on open or on switch.
  it('no focus moves into the panel on open or switch', async () => {
    const user = userEvent.setup();
    render(<TestOwner />);
    const layersTab = screen.getByRole('tab', { name: 'layers' });
    await user.click(layersTab);
    expect(document.activeElement).toBe(layersTab);
    const panel = screen.getByRole('tabpanel');
    expect(panel.contains(document.activeElement)).toBe(false);

    const styleTab = screen.getByRole('tab', { name: 'style' });
    await user.click(styleTab);
    expect(document.activeElement).toBe(styleTab);
    expect(panel.contains(document.activeElement)).toBe(false);
  });
});

describe('sheet host — the activeSheet contract', () => {
  // Under two mounted hosts every tab's aria-controls resolves to ITS OWN
  // panel (the observable consequence of one-seed id minting).
  it('every tab resolves aria-controls to its own panel under two mounts', () => {
    render(
      <>
        <TestOwner initialSheet="layers" />
        <TestOwner initialSheet="layers" />
      </>,
    );
    const panels = screen.getAllByRole('tabpanel');
    const tabs = screen.getAllByRole('tab', { name: 'layers' });
    expect(panels).toHaveLength(2);
    expect(tabs).toHaveLength(2);
    tabs.forEach((tab, i) => {
      const id = tab.getAttribute('aria-controls');
      expect(id).not.toBeNull();
      const resolved = document.getElementById(id!);
      expect(resolved).toBe(panels[i]);
    });
  });

  // The panel's aria-labelledby resolves to the ACTIVE tab, per instance.
  it('panel aria-labelledby resolves to the active tab, per instance', () => {
    render(
      <>
        <TestOwner initialSheet="layers" />
        <TestOwner initialSheet="style" />
      </>,
    );
    const panels = screen.getAllByRole('tabpanel');
    expect(panels).toHaveLength(2);
    panels.forEach((panel) => {
      const ref = panel.getAttribute('aria-labelledby');
      expect(ref).not.toBeNull();
      const target = document.getElementById(ref!);
      expect(target).not.toBeNull();
      expect(target!.getAttribute('role')).toBe('tab');
      expect(target!.getAttribute('aria-selected')).toBe('true');
      // the tab belongs to THIS panel — its aria-controls points back at it
      expect(target!.getAttribute('aria-controls')).toBe(panel.id);
    });
  });

  // Sanity — the panel exists iff a sheet is active (drive it through
  // the real interaction; a rerender with `initialSheet` cannot move state).
  it('the panel is mounted only while a sheet is active', async () => {
    const user = userEvent.setup();
    render(<TestOwner />);
    expect(screen.queryByRole('tabpanel')).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'basemap' }));
    expect(screen.getByRole('tabpanel')).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'basemap' }));
    expect(screen.queryByRole('tabpanel')).toBeNull();
  });
});
