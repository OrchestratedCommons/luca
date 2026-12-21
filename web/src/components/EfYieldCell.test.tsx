// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import EfYieldCell from './EfYieldCell';
import '../lib/i18n';

describe('EfYieldCell', () => {
  it('refuses a digit string that overflows to Infinity, without saving', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<EfYieldCell onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add yield' }));
    fireEvent.change(screen.getByLabelText('Yield (kg/ha)'), { target: { value: '9'.repeat(400) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });
});
