// SPDX-License-Identifier: Apache-2.0

// The overlay keyboard rules: focus moves in on open, Tab and Shift+Tab wrap inside, Escape closes the topmost
// overlay unless a control inside it claimed the press, and focus returns to the opener on close.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { markEscapeHandled, useModalFocus } from './useModalFocus';

function Overlay({ onClose, label, claimEscape = false }: { onClose: () => void; label: string; claimEscape?: boolean }) {
  const ref = useModalFocus<HTMLDivElement>(onClose);
  return (
    <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label}>
      <button type="button">{label} first</button>
      <button type="button" onKeyDown={(e) => { if (claimEscape && e.key === 'Escape') markEscapeHandled(e.nativeEvent); }}>
        {label} last
      </button>
    </div>
  );
}

function Page({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>opener</button>
      {open && <Overlay label="A" onClose={() => { onClose(); setOpen(false); }} />}
    </>
  );
}

const flushTimers = () => new Promise((r) => setTimeout(r, 5));

afterEach(() => { document.body.innerHTML = ''; });

describe('useModalFocus', () => {
  it('moves focus into the overlay on open and back to the opener on close', async () => {
    render(<Page />);
    const opener = screen.getByText('opener');
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog');
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('Tab from the last control wraps to the first, Shift+Tab from the first wraps to the last', () => {
    render(<Overlay label="A" onClose={() => {}} />);
    const first = screen.getByText('A first');
    const last = screen.getByText('A last');
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('Tab with focus outside the overlay brings it back inside', () => {
    render(<><button type="button">outside</button><Overlay label="A" onClose={() => {}} /></>);
    const outside = screen.getByText('outside');
    outside.focus();
    fireEvent.keyDown(outside, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByText('A first'));
  });

  it('Escape claimed by a control inside the overlay does not close it; an unclaimed one does', async () => {
    const onClose = vi.fn();
    render(<Overlay label="A" onClose={onClose} claimEscape />);
    fireEvent.keyDown(screen.getByText('A last'), { key: 'Escape' });
    await flushTimers();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByText('A first'), { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('a prevented Escape does not close the overlay', async () => {
    const onClose = vi.fn();
    render(<Overlay label="A" onClose={onClose} />);
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    e.preventDefault();
    window.dispatchEvent(e);
    await flushTimers();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('only the topmost overlay answers Escape', async () => {
    const closeA = vi.fn();
    const closeB = vi.fn();
    render(<><Overlay label="A" onClose={closeA} /><Overlay label="B" onClose={closeB} /></>);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(closeB).toHaveBeenCalledTimes(1));
    expect(closeA).not.toHaveBeenCalled();
  });
});
