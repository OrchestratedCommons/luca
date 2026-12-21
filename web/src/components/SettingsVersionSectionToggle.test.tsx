// SPDX-License-Identifier: Apache-2.0
//
// A user toggle survives later defaultOpen changes; See versions still opens.
import { describe, it, expect } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

import SettingsVersionSection from './SettingsVersionSection';
import { seeVersions } from '../lib/sourceCard';

const el = (open: boolean) => (
  <SettingsVersionSection gid="g" cfgKey="g" name="G" summary="s" defaultOpen={open}><p>body</p></SettingsVersionSection>
);
const hidden = () => screen.getByTestId('local-section-body-g').hidden;
const toggle = () => fireEvent.click(screen.getByTestId('local-section-toggle-g'));

describe('SettingsVersionSection user toggle', () => {
  it('(a) keeps a user collapse when defaultOpen goes false->true', () => {
    const { rerender } = render(el(false));
    toggle(); expect(hidden()).toBe(false);
    toggle(); expect(hidden()).toBe(true);
    rerender(el(true));
    expect(hidden()).toBe(true);
  });
  it('(b) keeps a user toggle when defaultOpen goes true->false', () => {
    const { rerender } = render(el(true));
    toggle(); toggle(); expect(hidden()).toBe(false);
    rerender(el(false));
    expect(hidden()).toBe(false);
  });
  it('(c) an untouched section follows defaultOpen', () => {
    const { rerender } = render(el(false));
    rerender(el(true)); expect(hidden()).toBe(false);
    rerender(el(false)); expect(hidden()).toBe(true);
  });
  it('(d) See versions opens its section, also after a user collapse', () => {
    render(el(true));
    toggle(); expect(hidden()).toBe(true);
    act(() => { seeVersions('g'); });
    expect(hidden()).toBe(false);
  });
});
