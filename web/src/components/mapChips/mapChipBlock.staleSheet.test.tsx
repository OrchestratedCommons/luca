// SPDX-License-Identifier: Apache-2.0
//
// When a surface stops offering the chip whose sheet is open, the active-sheet pointer must close. Otherwise
// MapChipBlock hides the sheet (`shown` null) but leaves `activeSheet` pointing at a chip that no longer exists:
// focus return could target an unmounted tab, the window Escape listener would still read the raw pointer, and the
// sheet would reopen by itself when the chip came back.

import { render, fireEvent, act } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import MapChipBlock from './MapChipBlock';
import { useMapChipBlock } from './useMapChipBlock';
import type { SheetId } from './types';

const ZONES = { tl: ['config'], tr: ['style', 'basemap'], br: [], bl: ['layers', 'time'] } as const;

function Harness({ sheets }: { sheets: readonly SheetId[] }) {
  const block = useMapChipBlock();
  return (
    <div className="map-content">
      <span data-testid="active">{String(block.activeSheet)}</span>
      <MapChipBlock block={block} zones={ZONES} sheets={sheets} renderSheet={(s) => <p data-testid="body">{s}</p>} />
    </div>
  );
}

const tab = (container: HTMLElement, sheet: SheetId) => {
  const el = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) => t.id.endsWith(`-chiptab-${sheet}`));
  if (!el) throw new Error(`no ${sheet} tab`);
  return el;
};

describe('a sheet whose chip disappears while open is CLOSED, not hidden', () => {
  it('shrinking `sheets` under an open Basemap sheet sets activeSheet to null, and the chip returning does not reopen it', () => {
    const all: SheetId[] = ['config', 'style', 'basemap', 'time', 'layers'];
    const { container, rerender, getByTestId, queryByTestId } = render(<Harness sheets={all} />);
    fireEvent.click(tab(container, 'basemap'));
    expect(getByTestId('active').textContent).toBe('basemap');
    expect(getByTestId('body').textContent).toBe('basemap');

    act(() => rerender(<Harness sheets={all.filter((s) => s !== 'basemap')} />));
    expect(getByTestId('active').textContent, 'the pointer must close with its chip').toBe('null');
    expect(queryByTestId('body')).toBeNull();

    act(() => rerender(<Harness sheets={all} />));
    expect(getByTestId('active').textContent, 'the chip coming back must not reopen its sheet by itself').toBe('null');
    expect(queryByTestId('body')).toBeNull();
  });
});
