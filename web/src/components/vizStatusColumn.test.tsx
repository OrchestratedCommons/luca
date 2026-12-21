// SPDX-License-Identifier: Apache-2.0

import { render, screen } from '@testing-library/react';
import type { Row } from '@tanstack/react-table';
import { describe, expect, it, vi } from 'vitest';
import i18n from '../lib/i18n';
import { makeVizStatusColumn } from './vizStatusColumn';

function mkRow(location_id: number) {
  return { original: { location_id } } as Row<{ location_id: number }>;
}

describe('makeVizStatusColumn', () => {
  it('renders a dash for a location with no status entry', () => {
    const col = makeVizStatusColumn({
      statuses: {},
      actingId: null,
      onTag: vi.fn(),
      onRetry: vi.fn(),
      onCancel: vi.fn(),
      t: (key: string) => i18n.t(key, { ns: 'common' }),
    });

    const cell = col.cell as any;
    expect(cell({ row: { original: { location_id: -1 } } })).toBe('—');
  });

  it('sorts action-needed rows first and keeps ties stable', () => {
    const col = makeVizStatusColumn({
      statuses: {
        10: { viz_status: 'Complete', sort_rank: 5 },
        20: { viz_status: 'Failed', sort_rank: 0 },
        30: { viz_status: 'Idle', sort_rank: 2 },
      },
      actingId: null,
      onTag: vi.fn(),
      onRetry: vi.fn(),
      onCancel: vi.fn(),
      t: (key: string) => i18n.t(key, { ns: 'common' }),
    });

    const sort = col.sortingFn as any;

    expect(sort(mkRow(20), mkRow(30))).toBeLessThan(0);
    expect(sort(mkRow(30), mkRow(10))).toBeLessThan(0);

    const tied = makeVizStatusColumn({
      statuses: {
        1: { viz_status: 'Idle', sort_rank: 2 },
        2: { viz_status: 'Idle', sort_rank: 2 },
      },
      actingId: null,
      onTag: vi.fn(),
      onRetry: vi.fn(),
      onCancel: vi.fn(),
      t: (key: string) => i18n.t(key, { ns: 'common' }),
    });

    expect((tied.sortingFn as any)(mkRow(1), mkRow(2))).toBeLessThan(0);
  });

  it('renders the idle label for a location with no status entry', () => {
    const col = makeVizStatusColumn({
      statuses: {},
      actingId: null,
      onTag: vi.fn(),
      onRetry: vi.fn(),
      onCancel: vi.fn(),
      t: (key: string) => i18n.t(key, { ns: 'common' }),
    });

    const cell = col.cell as any;
    render(cell({ row: { original: { location_id: 44 } } }));

    expect(screen.getByText(i18n.t('viz.status.idle', { ns: 'common' }))).toBeTruthy();
  });
});
