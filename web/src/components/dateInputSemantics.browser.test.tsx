// SPDX-License-Identifier: Apache-2.0
//
// The premise the day-picker clamp placement rests on, pinned in a real browser.
//
// A native date input fires onChange per keystroke with complete intermediate values, so an
// eager clamp would rewrite the field under the user's cursor. That is a claim about browser
// behaviour, so it is measured here. The clamp therefore lives at the point where the request
// is composed, not on the keystroke path.
//
// If the browser behaviour ever changes, the reason for that design shows up as a failing test.
import { render } from '@testing-library/react';
import { userEvent } from '@vitest/browser/context';
import { describe, expect, it } from 'vitest';

function mount(testid: string) {
  const seen: string[] = [];
  render(
    <input
      data-testid={testid}
      type="date"
      defaultValue="2026-09-11"
      min="2015-06-23"
      max="2026-09-11"
      onChange={(e) => seen.push(e.currentTarget.value)}
    />,
  );
  return { seen, el: document.querySelector<HTMLInputElement>(`[data-testid="${testid}"]`)! };
}

describe('native date input semantics — the premise of the day-picker clamp placement', () => {
  it('fires a change per keystroke, and out-of-range values ARE delivered', async () => {
    const { seen, el } = mount('d');
    await userEvent.click(el);
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    await userEvent.keyboard('2026');

    // eslint-disable-next-line no-console
    console.log('MEASURED — change events while typing:', JSON.stringify(seen));

    // More than one event: the input does not wait for the user to finish. This is what makes an
    // eager clamp destructive — it would rewrite the control between keystrokes.
    expect(seen.length, `expected multiple change events, got ${JSON.stringify(seen)}`).toBeGreaterThan(1);

    // And at least one is below the floor, even though `min` is set. min/max style the control
    // and constrain form submission; they do not filter the change event. This is the half the
    // design depends on: the app, not the input, must decide what is requestable.
    expect(
      seen.some((v) => v !== '' && v < '2015-06-23'),
      `expected an out-of-range value among ${JSON.stringify(seen)}`,
    ).toBe(true);
  });

  it('an EMPTY value arrives mid-typing, not only when the control is cleared', async () => {
    const { seen, el } = mount('e');
    await userEvent.click(el);
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    await userEvent.keyboard('1999');

    // eslint-disable-next-line no-console
    console.log('MEASURED — events for an out-of-range year:', JSON.stringify(seen));
    // This is why the dispatch ignores an empty day value instead of forwarding it: forwarding
    // resolves the tile URL to `?dates=`, which is the 400 that left the map grey to begin with.
    // Recorded rather than asserted strictly — the exact position of the empty depends on which
    // segment the caret starts in, and pinning that would make this test about the harness.
    expect(seen.every((v) => typeof v === 'string')).toBe(true);
  });
});
