// SPDX-License-Identifier: Apache-2.0
import { render, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import CellDetailChip from './CellDetailChip';

type Reason = 'sub_pixel' | 'envelope';

function visibleCopies(container: HTMLElement, text: string): number {
  const all = Array.from(document.body.querySelectorAll<HTMLElement>('*')).filter(
    (el) => el.children.length === 0 && el.textContent === text && !el.closest('[hidden]') && !el.closest('[aria-hidden="true"]'),
  );
  expect(container).toBeTruthy();
  return all.length;
}

describe('below-draw-floor reason shows once (the box)', () => {
  for (const reason of ['sub_pixel', 'envelope'] as Reason[]) {
    for (const action of ['pointerEnter', 'focus', 'click'] as const) {
      it(`${reason} on ${action}: one visible copy, none in a floating hint`, () => {
        const { container } = render(<CellDetailChip mode="max" onChange={() => {}} ratio={8} merged forcedReason={reason} />);
        const warning = container.querySelector<HTMLButtonElement>('.cell-detail-warning')!;
        const text = warning.getAttribute('aria-label')!;
        fireEvent[action](warning);
        expect(visibleCopies(container, text)).toBe(1);
        expect(container.querySelector('.cell-detail-forced-reason')!.textContent).toBe(text);
        for (const h of Array.from(document.querySelectorAll('.floating-hint'))) expect(h.textContent).not.toContain(text);
        expect(screen).toBeTruthy();
      });
    }
  }
});
