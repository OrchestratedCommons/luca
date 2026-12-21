// SPDX-License-Identifier: Apache-2.0

import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it } from 'vitest';
import i18n from '../lib/i18n';
import VizStatusCell from './VizStatusCell';

function renderCell(overrides: Partial<ComponentProps<typeof VizStatusCell>> = {}) {
  const onTag = vi.fn();
  const onRetry = vi.fn();
  const onCancel = vi.fn();

  render(
    <VizStatusCell
      status="Idle"
      acting={false}
      disabled={false}
      onTag={onTag}
      onRetry={onRetry}
      onCancel={onCancel}
      {...overrides}
    />,
  );

  return { onTag, onRetry, onCancel };
}

describe('VizStatusCell', () => {
  it('a status badge renders its label text and a decorative aria-hidden icon', () => {
    const { container } = render(
      <VizStatusCell
        status="Failed"
        acting={false}
        disabled={false}
        onTag={() => {}}
        onRetry={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByText(i18n.t('viz.status.failed', { ns: 'common' }))).toBeTruthy();
    expect(container.querySelector('.viz-badge__icon[aria-hidden="true"]')).toBeTruthy();
  });

  it('an Idle row offers the tag action', () => {
    renderCell({ status: 'Idle' });
    expect(screen.getByRole('button', { name: i18n.t('viz.actions.tag', { ns: 'common' }) })).toBeTruthy();
  });

  it('a Failed row offers the retry action', () => {
    renderCell({ status: 'Failed' });
    expect(screen.getByRole('button', { name: i18n.t('viz.actions.retry', { ns: 'common' }) })).toBeTruthy();
  });

  it('a Requested row offers the cancel action', () => {
    renderCell({ status: 'Requested' });
    expect(screen.getByRole('button', { name: i18n.t('viz.actions.cancel', { ns: 'common' }) })).toBeTruthy();
  });

  it('Complete and Processing render no action button', () => {
    const { rerender } = render(
      <VizStatusCell
        status="Complete"
        acting={false}
        disabled={false}
        onTag={() => {}}
        onRetry={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();

    rerender(
      <VizStatusCell
        status="Processing"
        acting={false}
        disabled={false}
        onTag={() => {}}
        onRetry={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.queryByRole('button')).toBeNull();
  });

  it('reserved empty-result value (out_of_coverage) renders safely without crashing', () => {
    const { container } = render(
      <VizStatusCell
        status="out_of_coverage"
        acting={false}
        disabled={false}
        onTag={() => {}}
        onRetry={() => {}}
        onCancel={() => {}}
      />,
    );
    // The reserved value is not a renderable gate state: it must fall back safely (no crash,
    // no invented gate message), matching wireState.ts's unavailable fallback.
    expect(screen.getByText(i18n.t('wire.state.unavailable', { ns: 'common' }))).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.querySelector('.viz-badge')).toBeTruthy();
  });

  it('the action button is disabled while another action is in flight', () => {
    renderCell({ status: 'Idle', disabled: true });
    const btn = screen.getByRole('button', { name: i18n.t('viz.actions.tag', { ns: 'common' }) }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('a Stale status is shown as Idle', () => {
    renderCell({ status: 'Stale' });
    expect(screen.getByText(i18n.t('viz.status.idle', { ns: 'common' }))).toBeTruthy();
    expect(screen.queryByText('Stale')).toBeNull();
  });

  it('the error message becomes the title of the retry button', () => {
    renderCell({ status: 'Failed', errorMessage: 'blocked' });
    const btn = screen.getByRole('button', { name: i18n.t('viz.actions.retry', { ns: 'common' }) });
    expect(btn.getAttribute('title')).toBe('blocked');
  });

  it('the status label renders in the es locale', async () => {
    const prev = i18n.language;
    await i18n.changeLanguage('es');
    try {
      renderCell({ status: 'Failed' });
      expect(screen.getByText(i18n.t('viz.status.failed', { ns: 'common', lng: 'es' }))).toBeTruthy();
    } finally {
      await i18n.changeLanguage(prev || 'en');
    }
  });

  // Regression: the cell renders inside a DataTable <tr> that carries
  // onRowClick (PostTab opens the detail drawer, AlertsTab selects the row). Without
  // stopPropagation an action click ALSO bubbles to the row handler, so tagging would
  // open the drawer too. Matches the established in-row action convention (AlertsTab).
  it.each([
    ['Idle', 'viz.actions.tag'],
    ['Failed', 'viz.actions.retry'],
    ['Requested', 'viz.actions.cancel'],
  ] as const)('action click does not bubble to the row handler (%s)', (status, actionKey) => {
    const onRowClick = vi.fn();
    const handlers = { onTag: vi.fn(), onRetry: vi.fn(), onCancel: vi.fn() };

    render(
      <table>
        <tbody>
          <tr onClick={onRowClick}>
            <td>
              <VizStatusCell status={status} acting={false} disabled={false} {...handlers} />
            </td>
          </tr>
        </tbody>
      </table>,
    );

    fireEvent.click(screen.getByRole('button', { name: i18n.t(actionKey, { ns: 'common' }) }));

    const fired = {
      'viz.actions.tag': handlers.onTag,
      'viz.actions.retry': handlers.onRetry,
      'viz.actions.cancel': handlers.onCancel,
    }[actionKey];
    expect(fired).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('uses a real button action', () => {
    const { onTag } = renderCell({ status: 'Idle' });
    const btn = screen.getByRole('button', { name: i18n.t('viz.actions.tag', { ns: 'common' }) });
    fireEvent.click(btn);
    expect(onTag).toHaveBeenCalledTimes(1);
  });
});
