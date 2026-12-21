// SPDX-License-Identifier: Apache-2.0
//
// Chip tablist structure, jsdom lane: roving tabindex, keyboard handling, tablist/tab ownership and activation, plus a
// check that MAP_CHIP_ORDER equals the mandated literal sequence. The accessibility-tree checks (computed a11y tree,
// aria-owns reparenting, id collision) live in the browser lane (mapChipTablist.a11ytree.browser.test.tsx), since
// jsdom computes no a11y tree.
//
// The fixture is ChipSurfaceHarness (mapChipFixture.tsx): a stand-in for the owning surface that mounts the components
// into four sibling zone containers standing in for TL/TR/BL/BR. It mounts into no production surface.

import { render, fireEvent, waitFor } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import { describe, it, expect } from 'vitest';
import { MAP_CHIP_ORDER } from './index';
import MapChipTab from './MapChipTab';
import { ChipSurfaceHarness } from './mapChipFixture';
import type { SheetId } from './types';

// The mandated literal sequence, written out independently of MAP_CHIP_ORDER: the check and its subject must not read
// the same source, or an incorrect permutation passes every check that derives from it. The keyboard order is the
// order in which the zones read: layers, time, datasets, clear (TL), basemap (TR), style, config (BR). Edit this
// literal only when the intended order changes; editing it to chase a red turns the check into a mirror.
const MANDATED_ORDER: readonly SheetId[] = [
  'layers',
  'time',
  'datasets',
  'clear',
  'basemap',
  'style',
  'config',
];

function tabByLabel(container: HTMLElement, label: string): HTMLButtonElement {
  const el = container.querySelector(`[role="tab"][aria-label="${label}"]`);
  if (!el) throw new Error(`no tab with aria-label "${label}"`);
  return el as HTMLButtonElement;
}

describe('MAP_CHIP_ORDER equals the mandated sequence', () => {
  // This literal is written out by hand so the constant cannot silently disagree with the intended order; that only
  // works if a change here records a deliberate change of the order. If this line is edited merely to chase a red,
  // the check becomes a mirror and stops checking anything.
  it('MAP_CHIP_ORDER is exactly layers→time→datasets→clear→basemap→style→config', () => {
    expect(MAP_CHIP_ORDER).toEqual(MANDATED_ORDER);
    // And it is a complete, non-duplicated set of the seven SheetIds.
    expect(new Set(MAP_CHIP_ORDER).size).toBe(7);
    expect(MAP_CHIP_ORDER).toHaveLength(7);
  });
});

describe('precondition — the seven resolved names are pairwise distinct', () => {
  it('the en names for MAP_CHIP_ORDER are all distinct (the name join key is real)', () => {
    const { label } = renderLabelled();
    const names = MAP_CHIP_ORDER.map((s) => label(s));
    expect(new Set(names).size).toBe(7);
  });
});

function renderLabelled() {
  const result: { label: (s: SheetId) => string; title: string } = { label: () => '', title: '' };
  function Inner() {
    const { t } = useTranslation('map');
    result.label = (s: SheetId) => t(`chips.${s}`);
    result.title = t('chips.title');
    return null;
  }
  render(<Inner />);
  return result;
}

describe('roles and the selection exclusivity', () => {
  it('renders one role=tablist and seven role=tab; tablist is ancestor of no tab', () => {
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    const surface = container.querySelector('[data-surface="S"]')!;
    const tablist = surface.querySelector('[role="tablist"]')!;
    const tabs = surface.querySelectorAll('[role="tab"]');
    expect(tablist).not.toBeNull();
    expect(tabs).toHaveLength(7);
    // The tablist container is NOT an ancestor of any tab.
    for (const tab of Array.from(tabs)) {
      expect(tablist.contains(tab), 'tablist must not be an ancestor of a tab').toBe(false);
    }
  });

  it('with nothing selected, zero tabs are aria-selected and layers holds tabindex=0', () => {
    const { label } = renderLabelled();
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    const surface = container.querySelector('[data-surface="S"]')!;
    const selected = surface.querySelectorAll('[role="tab"][aria-selected="true"]');
    expect(selected).toHaveLength(0);
    // Empty state: the entry tab is the FIRST in MAP_CHIP_ORDER, which is `layers`.
    expect(tabByLabel(surface as HTMLElement, label('layers')).tabIndex).toBe(0);
    for (const s of MAP_CHIP_ORDER.slice(1)) {
      expect(tabByLabel(surface as HTMLElement, label(s)).tabIndex).toBe(-1);
    }
  });

  it('exactly one tab is aria-selected when one is selected', () => {
    const { label } = renderLabelled();
    const { container } = render(
      <ChipSurfaceHarness dataSurface="S" initialActiveSheet="basemap" />,
    );
    const surface = container.querySelector('[data-surface="S"]')!;
    const selected = surface.querySelectorAll('[role="tab"][aria-selected="true"]');
    expect(selected).toHaveLength(1);
    expect(selected[0].getAttribute('aria-label')).toBe(label('basemap'));
  });

  it('a chip never carries aria-pressed', () => {
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    expect(container.querySelector('[aria-pressed]')).toBeNull();
  });

  it('a chip never carries aria-controls', () => {
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    expect(container.querySelector('[aria-controls]')).toBeNull();
  });
});

describe('accessible names', () => {
  it('tablist is named chips.title and it is distinct from rail.title', () => {
    const { title } = renderLabelled();
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    const surface = container.querySelector('[data-surface="S"]')!;
    const tablist = surface.querySelector('[role="tablist"]')!;
    expect(tablist.getAttribute('aria-label')).toBe(title);
    expect(title).toBe('Map layer controls');
    expect(title).not.toBe('Map controls'); // rail.title
  });

  it('every chip carries aria-label AND a hover/focus hint with the same label, and the label is not title-only', () => {
    const { label } = renderLabelled();
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    const surface = container.querySelector('[data-surface="S"]')!;
    for (const s of MAP_CHIP_ORDER) {
      const tab = tabByLabel(surface as HTMLElement, label(s));
      expect(tab.getAttribute('aria-label')).toBe(label(s));
      // The label reaches a sighted pointer user through the shared floating hint (which replaced
      // the native `title` that the browser drew squeezed beside the map's right edge).
      fireEvent.pointerEnter(tab);
      expect(document.querySelector('.floating-hint.map-control-hint')?.textContent).toBe(label(s));
      fireEvent.pointerLeave(tab);
    }
  });
});

describe('focus-movement keys only are cancelled', () => {
  function dispatchKey(el: Element, key: string): KeyboardEvent {
    const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return ev;
  }

  it('Left/Right/Home/End are preventDefault-ed; Enter/Space are NOT', () => {
    const { label } = renderLabelled();
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    const surface = container.querySelector('[data-surface="S"]')!;
    const tab = tabByLabel(surface as HTMLElement, label('config'));
    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) {
      const ev = dispatchKey(tab, key);
      expect(ev.defaultPrevented, `${key} must be cancelled`).toBe(true);
    }
    // Enter and Space must NOT be cancelled: cancelling them suppresses the native click through which
    // activation is aligned.
    for (const key of ['Enter', ' ']) {
      const ev = dispatchKey(tab, key);
      expect(ev.defaultPrevented, `${JSON.stringify(key)} must NOT be cancelled`).toBe(false);
    }
    // Up/Down and Escape are left entirely alone.
    for (const key of ['ArrowUp', 'ArrowDown', 'Escape']) {
      const ev = dispatchKey(tab, key);
      expect(ev.defaultPrevented, `${key} must NOT be cancelled`).toBe(false);
    }
  });
});

describe('arrows never change activeSheet', () => {
  it('ArrowRight on a tab does not call onSheetChange', () => {
    const onSheetChange = vi.fn();
    const onFocusedSheetChange = vi.fn();
    const tabRefs = { current: { config: null, datasets: null, style: null, basemap: null, time: null, layers: null, clear: null } };
    const { container } = render(
      <MapChipTab
        sheet="config"
        uid="u"
        tabRefs={tabRefs}
        activeSheet="config"
        focusedSheet={undefined}
        onSheetChange={onSheetChange}
        onFocusedSheetChange={onFocusedSheetChange}
      />,
    );
    fireEvent.keyDown(container.querySelector('[role="tab"]')!, { key: 'ArrowRight' });
    expect(onSheetChange).not.toHaveBeenCalled();
  });
});

describe('roving tabindex follows focus', () => {
  // The ring opens on Layers, and the chip after it is Date periods.
  it('after ArrowRight on layers, focus moves to time and time holds tabindex=0', async () => {
    const { label } = renderLabelled();
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    const surface = container.querySelector('[data-surface="S"]')!;
    const layers = tabByLabel(surface as HTMLElement, label('layers'));
    layers.focus();
    await waitFor(() => expect(layers.tabIndex).toBe(0));

    fireEvent.keyDown(layers, { key: 'ArrowRight' });
    // The handler focuses time via tabRefs; onFocus records it as focusedSheet.
    await waitFor(() => {
      const time = tabByLabel(surface as HTMLElement, label('time'));
      expect(time.tabIndex).toBe(0);
      expect(layers.tabIndex).toBe(-1);
    });
  });

  it('Home/End jump to first/last in MAP_CHIP_ORDER', async () => {
    const { label } = renderLabelled();
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    const surface = container.querySelector('[data-surface="S"]')!;
    const style = tabByLabel(surface as HTMLElement, label('style'));
    style.focus();
    await waitFor(() => expect(style.tabIndex).toBe(0));

    fireEvent.keyDown(style, { key: 'Home' });
    await waitFor(() => expect(tabByLabel(surface as HTMLElement, label('layers')).tabIndex).toBe(0));

    const layers = tabByLabel(surface as HTMLElement, label('layers'));
    fireEvent.keyDown(layers, { key: 'End' });
    await waitFor(() => expect(tabByLabel(surface as HTMLElement, label('config')).tabIndex).toBe(0));
  });

  it('ArrowRight wraps from the LAST chip (config) back to layers', async () => {
    const { label } = renderLabelled();
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    const surface = container.querySelector('[data-surface="S"]')!;
    const last = tabByLabel(surface as HTMLElement, label('config'));
    last.focus();
    await waitFor(() => expect(last.tabIndex).toBe(0));
    fireEvent.keyDown(last, { key: 'ArrowRight' });
    await waitFor(() => expect(tabByLabel(surface as HTMLElement, label('layers')).tabIndex).toBe(0));
  });
});

describe('focusedSheet is updated by the focus event (any path)', () => {
  it('script focus on layers makes layers the entry tab (outranks activeSheet)', async () => {
    const { label } = renderLabelled();
    const { container } = render(
      <ChipSurfaceHarness dataSurface="S" initialActiveSheet="style" />,
    );
    const surface = container.querySelector('[data-surface="S"]')!;
    // With style selected but nothing focused, entry = style (clause 2).
    await waitFor(() => expect(tabByLabel(surface as HTMLElement, label('style')).tabIndex).toBe(0));

    // Script-originated focus on layers (no arrow key involved): the focus event
    // must record it as focusedSheet and it becomes the entry (clause 1).
    tabByLabel(surface as HTMLElement, label('layers')).focus();
    await waitFor(() => {
      expect(tabByLabel(surface as HTMLElement, label('layers')).tabIndex).toBe(0);
      expect(tabByLabel(surface as HTMLElement, label('style')).tabIndex).toBe(-1);
    });
  });
});

describe('remounting zones does not clear focusedSheet', () => {
  it('after focusing a tab, remounting the zone containers keeps it the entry tab', async () => {
    const { label } = renderLabelled();
    const { container, rerender } = render(
      <ChipSurfaceHarness dataSurface="S" remountSignal={0} />,
    );
    const surface = container.querySelector('[data-surface="S"]')!;
    const time = tabByLabel(surface as HTMLElement, label('time'));
    time.focus();
    await waitFor(() => expect(time.tabIndex).toBe(0));

    // Remount the zone containers (chips) — the surface and focusedSheet persist.
    rerender(<ChipSurfaceHarness dataSurface="S" remountSignal={1} />);
    const surface2 = container.querySelector('[data-surface="S"]')!;
    await waitFor(() => {
      expect(tabByLabel(surface2 as HTMLElement, label('time')).tabIndex).toBe(0);
    });
  });
});

describe('activation via click, pointer and keyboard identical', () => {
  it('click toggles onSheetChange (next = sheet, or null when re-activating the active tab)', () => {
    const onSheetChange = vi.fn();
    const onFocusedSheetChange = vi.fn();
    const tabRefs = { current: { config: null, datasets: null, style: null, basemap: null, time: null, layers: null, clear: null } };
    const { container, rerender } = render(
      <MapChipTab
        sheet="config" uid="u" tabRefs={tabRefs} activeSheet={null}
        focusedSheet={undefined} onSheetChange={onSheetChange} onFocusedSheetChange={onFocusedSheetChange}
      />,
    );
    const tab = container.querySelector('[role="tab"]')!;
    fireEvent.click(tab);
    expect(onSheetChange).toHaveBeenLastCalledWith('config');

    // Re-activating the active tab closes it (next = null).
    rerender(
      <MapChipTab
        sheet="config" uid="u" tabRefs={tabRefs} activeSheet="config"
        focusedSheet={undefined} onSheetChange={onSheetChange} onFocusedSheetChange={onFocusedSheetChange}
      />,
    );
    fireEvent.click(container.querySelector('[role="tab"]')!);
    expect(onSheetChange).toHaveBeenLastCalledWith(null);
  });

  it('the chip tablist binds NO keydown handler for Enter/Space (activation is click-only)', () => {
    const onSheetChange = vi.fn();
    const tabRefs = { current: { config: null, datasets: null, style: null, basemap: null, time: null, layers: null, clear: null } };
    const { container } = render(
      <MapChipTab
        sheet="config" uid="u" tabRefs={tabRefs} activeSheet={null}
        focusedSheet={undefined} onSheetChange={onSheetChange} onFocusedSheetChange={vi.fn()}
      />,
    );
    const tab = container.querySelector('[role="tab"]')!;
    const dispatch = (key: string) => {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      tab.dispatchEvent(ev);
      return ev;
    };
    dispatch('Enter');
    dispatch(' ');
    // No keydown handler activates — activation happens ONLY through the button click.
    expect(onSheetChange).not.toHaveBeenCalled();
  });
});

describe('no Escape binding, no dismissal path', () => {
  it('Escape on a tab is not cancelled and does not activate or move focus', () => {
    const onSheetChange = vi.fn();
    const tabRefs = { current: { config: null, datasets: null, style: null, basemap: null, time: null, layers: null, clear: null } };
    const { container } = render(
      <MapChipTab
        sheet="config" uid="u" tabRefs={tabRefs} activeSheet={null}
        focusedSheet={undefined} onSheetChange={onSheetChange} onFocusedSheetChange={vi.fn()}
      />,
    );
    const tab = container.querySelector('[role="tab"]')!;
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    tab.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(onSheetChange).not.toHaveBeenCalled();
  });
});

describe('STRANDING: the ring survives suppressed aria-owns', () => {
  it('with aria-owns suppressed, all seven chips stay reachable and traversable', async () => {
    const { label } = renderLabelled();
    const { container } = render(
      <ChipSurfaceHarness dataSurface="S" ariaOwnsOverride={null} />,
    );
    const surface = container.querySelector('[data-surface="S"]')!;
    // Control: the ownership relationship is gone (no aria-owns attribute).
    expect(surface.querySelector('[role="tablist"]')!.hasAttribute('aria-owns')).toBe(false);

    const layers = tabByLabel(surface as HTMLElement, label('layers'));
    layers.focus();
    await waitFor(() => expect(layers.tabIndex).toBe(0));

    // Traverse the whole ring by arrows — every tab must become reachable and
    // take tabindex=0. This proves the ring is bound to MAP_CHIP_ORDER, not to
    // the aria-owns relationship.
    let current = layers;
    // The ring, opened on Layers.
    for (const expected of ['time', 'datasets', 'clear', 'basemap', 'style', 'config', 'layers']) {
      fireEvent.keyDown(current, { key: 'ArrowRight' });
      await waitFor(() => expect(tabByLabel(surface as HTMLElement, label(expected as SheetId)).tabIndex).toBe(0));
      current = tabByLabel(surface as HTMLElement, label(expected as SheetId));
    }
  });
});

describe('one ring, seven tabs in four containers; no sibling dependency', () => {
  it('the ring traverses across separate zone containers (no DOM siblinghood)', async () => {
    const { label } = renderLabelled();
    const { container } = render(<ChipSurfaceHarness dataSurface="S" />);
    const surface = container.querySelector('[data-surface="S"]')!;
    // `clear` is the LAST TL chip and `basemap` is the WHOLE TR zone, so the cross-zone hop this test is about is
    // clear -> basemap: any hop inside one container would prove nothing.
    const clear = tabByLabel(surface as HTMLElement, label('clear'));
    clear.focus();
    await waitFor(() => expect(clear.tabIndex).toBe(0));

    const clearParent = clear.parentElement!;
    fireEvent.keyDown(clear, { key: 'ArrowRight' });
    await waitFor(() => {
      const basemap = tabByLabel(surface as HTMLElement, label('basemap'));
      expect(basemap.tabIndex).toBe(0);
      expect(basemap.parentElement).not.toBe(clearParent);
    });
  });
});

describe('two co-mounted surfaces; arrows in surface A stay in surface A', () => {
  it('focus movement is per-surface (tabRefs); a Right in A cannot land in B', async () => {
    const { label } = renderLabelled();
    const { container } = render(
      <div>
        <ChipSurfaceHarness dataSurface="B" />
        <ChipSurfaceHarness dataSurface="A" />
      </div>,
    );
    const surfaceA = container.querySelector('[data-surface="A"]')!;
    const surfaceB = container.querySelector('[data-surface="B"]')!;

    // Control 1: both surfaces actually mounted (seven tabs each) — a two-surface
    // test whose second surface never mounted would pass vacuously.
    expect(surfaceA.querySelectorAll('[role="tab"]')).toHaveLength(7);
    expect(surfaceB.querySelectorAll('[role="tab"]')).toHaveLength(7);
    // Control 2: surface B precedes surface A in document order (the determinism
    // operand the check rests on).
    expect(surfaceB.compareDocumentPosition(surfaceA) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const aLayers = tabByLabel(surfaceA as HTMLElement, label('layers'));
    aLayers.focus();
    await waitFor(() => expect(aLayers.tabIndex).toBe(0));

    fireEvent.keyDown(aLayers, { key: 'ArrowRight' });
    // Focus stays inside surface A (tabRefs is per-surface by construction).
    await waitFor(() => {
      expect(surfaceA.contains(document.activeElement)).toBe(true);
      expect(tabByLabel(surfaceA as HTMLElement, label('time')).tabIndex).toBe(0);
    });
    // And surface B's tabs are untouched.
    expect(tabByLabel(surfaceB as HTMLElement, label('datasets')).tabIndex).toBe(-1);
  });
});

// Re-exported for the browser lane's shared helpers where useful.
export { MANDATED_ORDER };
