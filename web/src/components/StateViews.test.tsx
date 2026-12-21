// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Loading, ErrorPanel } from './StateViews';

describe('StateViews i18n', () => {
  it('renders loading text from catalog', () => {
    render(<Loading />);
    expect(screen.getByText('Loading...')).toBeTruthy();
  });

  it('renders error title + retry text from catalog', () => {
    const onRetry = vi.fn();
    render(<ErrorPanel error="Network down" onRetry={onRetry} />);

    expect(screen.getByText('Error')).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Retry' });
    expect(button).toBeTruthy();

    fireEvent.click(button);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
