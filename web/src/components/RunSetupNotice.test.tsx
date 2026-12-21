// SPDX-License-Identifier: Apache-2.0

// The shared Global Settings statement: it names none, Latest (manifest), a saved setup, a dated setup or a setup
// changed by hand, with the dates from the profile list read; it never shows __latest__, never writes Settings and
// carries no switch or candidate list. The new-list surface carries the settings link.

import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../lib/i18n';
import type { ProfileActive } from '../types/results';
import RunSetupNotice, { RunListCheckNotice, listCheckAckText } from './RunSetupNotice';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'lists', ...(opts ?? {}) });
const tc = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const renderNotice = (el: ReactElement) => render(<MemoryRouter>{el}</MemoryRouter>);
const active = (name: string, appliedAt: string | null, asOf: string | null = null): ProfileActive => ({
  name, applied_at: appliedAt, as_of: asOf, resolved: {},
});

describe('RunSetupNotice', () => {
  beforeEach(() => {
    void i18n.changeLanguage('en');
  });

  it('T1 states each Global Settings variant with its name and dates, and never shows __latest__', () => {
    const { rerender } = renderNotice(
      <RunSetupNotice setup={{ kind: 'latest', name: '__latest__' }} active={active('__latest__', '2026-12-03T08:00:00Z')} />,
    );
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('runSetup.latest', { name: tc('dataUsed.latestProfile'), date: '2026-12-03' }),
    );
    expect(screen.getByTestId('run-setup-statement').textContent).not.toContain('__latest__');

    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'saved', name: 'FY2025' }} active={active('FY2025', '2026-12-04T08:00:00Z')} /></MemoryRouter>);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('runSetup.saved', { name: 'FY2025', date: '2026-12-04' }),
    );

    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'saved', name: 'Mid-2024' }} active={active('Mid-2024', '2026-12-05T08:00:00Z', '2024-06-30')} /></MemoryRouter>);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('runSetup.dated', { name: 'Mid-2024', asOf: '2024-06-30', date: '2026-12-05' }),
    );

    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'saved', name: 'Mid-2024' }} active={active('Mid-2024', '2026-12-05T08:00:00Z', '2024-06-30T00:00:00Z')} /></MemoryRouter>);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('runSetup.dated', { name: 'Mid-2024', asOf: '2024-06-30', date: '2026-12-05' }),
    );

    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'modified', name: 'FY2025' }} active={active('FY2025', '2026-12-04T08:00:00Z')} /></MemoryRouter>);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('runSetup.modified', { name: 'FY2025', date: '2026-12-04' }),
    );

    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'none', name: null }} active={null} /></MemoryRouter>);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(t('runSetup.none'));
  });

  it('T2 a missing, unmatched or undated active entry says not recorded instead of guessing a date', () => {
    const { rerender } = renderNotice(
      <RunSetupNotice setup={{ kind: 'latest', name: '__latest__' }} active={active('__latest__', null)} />,
    );
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('runSetup.latest', { name: tc('dataUsed.latestProfile'), date: t('rerun.notRecorded') }),
    );

    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'saved', name: 'FY2025' }} active={active('Other', '2026-12-04T08:00:00Z')} /></MemoryRouter>);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('runSetup.saved', { name: 'FY2025', date: t('rerun.notRecorded') }),
    );
  });

  it('T3 the new-list surface carries the changeHint with a link to /settings and no switch or candidates', () => {
    renderNotice(<RunSetupNotice setup={{ kind: 'saved', name: 'FY2025' }} active={active('FY2025', '2026-12-04T08:00:00Z')} surface="newList" />);
    const hint = screen.getByTestId('run-setup-change-hint');
    expect(hint.textContent).toBe(t('runSetup.changeHint'));
    const link = hint.querySelector('a');
    expect(link).toBeTruthy();
    expect(link!.getAttribute('href')).toBe('/settings');
    expect(link!.textContent).toBe(`${tc('nav.settings')} > ${tc('settings.sourcesTitle')}`);
    expect(screen.queryByTestId('run-setup-switch')).toBeNull();
    expect(screen.queryByTestId('run-setup-candidates')).toBeNull();
    expect(screen.queryByTestId('run-setup-switch-dialog')).toBeNull();
  });

  it('T4 the dialog surface states off variants and the on status with its turn-off hint only', () => {
    const { rerender } = renderNotice(
      <RunSetupNotice setup={{ kind: 'none', name: null }} active={null} surface="dialog" />,
    );
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(t('rerun.latest.statusOff'));
    expect(screen.queryByTestId('run-setup-change-hint')).toBeNull();

    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'saved', name: 'Mid-2024' }} active={active('Mid-2024', '2026-12-05T08:00:00Z', '2024-06-30')} surface="dialog" /></MemoryRouter>);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('rerun.latest.statusOffDated', { name: 'Mid-2024', asOf: '2024-06-30', date: '2026-12-05' }),
    );

    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'saved', name: 'Mid-2024' }} active={active('Mid-2024', '2026-12-05T08:00:00Z', '2024-06-30T00:00:00Z')} surface="dialog" /></MemoryRouter>);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('rerun.latest.statusOffDated', { name: 'Mid-2024', asOf: '2024-06-30', date: '2026-12-05' }),
    );

    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'modified', name: 'FY2025' }} active={active('FY2025', '2026-12-04T08:00:00Z')} surface="dialog" /></MemoryRouter>);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('rerun.latest.statusOffModified', { name: 'FY2025', date: '2026-12-04' }),
    );

    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'saved', name: 'Mid-2024' }} active={active('Mid-2024', '2026-12-04T08:00:00Z')} surface="dialog" switched /></MemoryRouter>);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(t('rerun.latest.statusOn'));
    expect(screen.getByTestId('run-setup-turn-off').textContent).toBe(t('rerun.latest.turnOffHint'));
  });

  it('T4b applied Latest on the dialog surface states statusOnByGlobal and latestSettingsFollow, with no turn-off hint', () => {
    renderNotice(
      <RunSetupNotice
        setup={{ kind: 'latest', name: 'Custom' }}
        active={active('Custom', '2026-12-03T08:00:00Z')}
        surface="dialog"
      />,
    );
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(t('rerun.latest.statusOnByGlobal'));
    expect(screen.getByTestId('run-setup-latest-follow').textContent).toBe(t('rerun.latest.latestSettingsFollow'));
    expect(screen.queryByTestId('run-setup-turn-off')).toBeNull();
  });

  it('L8 both surfaces render the same list cost text, a null cost is named with no dollar figure, and the ack rule has its three cases', () => {
    const cost = { requests: 1, max_bytes: 4097, max_cost_usd: 0.37, price_label: 'AWS list prices' };
    const { unmount } = renderNotice(
      <RunSetupNotice
        setup={{ kind: 'saved', name: 'FY2025' }}
        active={active('FY2025', '2026-12-04T08:00:00Z')}
        surface="dialog"
        switched
        willReadList
        listCheckCost={cost}
        showCost
        costTestId="rerun-list-check-cost"
      />,
    );
    const dialogCost = screen.getByTestId('rerun-list-check-cost').textContent;
    unmount();

    const newView = renderNotice(
      <RunSetupNotice
        setup={{ kind: 'latest', name: '__latest__' }}
        active={active('__latest__', '2026-12-03T08:00:00Z')}
        surface="newList"
        willReadList
        listCheckCost={cost}
        showCost
        costTestId="upload-list-check-cost"
      />,
    );
    expect(screen.getByTestId('upload-list-check-cost').textContent).toBe(dialogCost);
    expect(dialogCost).toContain('$0.37');
    newView.unmount();

    const nullView = renderNotice(
      <RunSetupNotice
        setup={{ kind: 'saved', name: 'FY2025' }}
        active={active('FY2025', '2026-12-04T08:00:00Z')}
        surface="dialog"
        switched
        willReadList
        listCheckCost={null}
        showCost
        costTestId="rerun-list-check-cost"
      />,
    );
    const dialogNull = screen.getByTestId('rerun-list-check-cost').textContent;
    expect(dialogNull).toBe(t('rerun.costListCheckUnknown'));
    expect(dialogNull).not.toContain('$');
    nullView.unmount();

    const newNull = renderNotice(
      <RunSetupNotice
        setup={{ kind: 'latest', name: '__latest__' }}
        active={active('__latest__', '2026-12-03T08:00:00Z')}
        surface="newList"
        willReadList
        listCheckCost={null}
        showCost
        costTestId="upload-list-check-cost"
      />,
    );
    expect(screen.getByTestId('upload-list-check-cost').textContent).toBe(t('rerun.costListCheckUnknown'));
    expect(screen.getByTestId('upload-list-check-cost').textContent).not.toContain('$');
    newNull.unmount();

    const analysisCost = t('rerun.analysisCostUnknown');
    expect(listCheckAckText(t, { willReadList: true, listCheckCost: cost, localMayBill: true, analysisCost }))
      .toBe(t('rerun.ackLatestLocal', { checkCost: '0.37', analysisCost }));
    expect(listCheckAckText(t, { willReadList: true, listCheckCost: cost, localMayBill: false, analysisCost }))
      .toBe(t('rerun.ackWithListCheck', { checkCost: '0.37', analysisCost }));
    expect(listCheckAckText(t, { willReadList: true, listCheckCost: null, localMayBill: true, analysisCost }))
      .toBe(t('rerun.ack'));
  });

  it('D-T1 a changed list-check cost clears a ticked acknowledgement once', () => {
    const onAckChange = vi.fn();
    const cost = (max: number) => ({ requests: 1, max_bytes: 4097, max_cost_usd: max, price_label: 'AWS list prices' });
    const view = renderNotice(
      <RunListCheckNotice
        showAck
        willReadList
        listCheckCost={cost(0.01)}
        analysisCost="$0.02"
        ackChecked
        onAckChange={onAckChange}
      />,
    );
    view.rerender(
      <MemoryRouter>
        <RunListCheckNotice
          showAck
          willReadList
          listCheckCost={cost(0.02)}
          analysisCost="$0.02"
          ackChecked
          onAckChange={onAckChange}
        />
      </MemoryRouter>,
    );
    expect(onAckChange).toHaveBeenCalledTimes(1);
    expect(onAckChange).toHaveBeenCalledWith(false);
  });

  it('D-T2 a changed analysis cost clears a ticked acknowledgement', () => {
    const onAckChange = vi.fn();
    const cost = { requests: 1, max_bytes: 4097, max_cost_usd: 0.01, price_label: 'AWS list prices' };
    const view = renderNotice(
      <RunListCheckNotice
        showAck
        willReadList
        listCheckCost={cost}
        analysisCost="$0.02"
        ackChecked
        onAckChange={onAckChange}
      />,
    );
    view.rerender(
      <MemoryRouter>
        <RunListCheckNotice
          showAck
          willReadList
          listCheckCost={cost}
          analysisCost="$0.03"
          ackChecked
          onAckChange={onAckChange}
        />
      </MemoryRouter>,
    );
    expect(onAckChange).toHaveBeenCalledTimes(1);
    expect(onAckChange).toHaveBeenCalledWith(false);
  });

  it('D-T3 identical figures or an unticked box do not clear the acknowledgement', () => {
    const cost = (max: number) => ({ requests: 1, max_bytes: 4097, max_cost_usd: max, price_label: 'AWS list prices' });
    const onIdentical = vi.fn();
    const view = renderNotice(
      <RunListCheckNotice
        showAck
        willReadList
        listCheckCost={cost(0.01)}
        analysisCost="$0.02"
        ackChecked
        onAckChange={onIdentical}
      />,
    );
    view.rerender(
      <MemoryRouter>
        <RunListCheckNotice
          showAck
          willReadList
          listCheckCost={cost(0.01)}
          analysisCost="$0.02"
          captionTestId="another-caption"
          ackChecked
          onAckChange={onIdentical}
        />
      </MemoryRouter>,
    );
    expect(onIdentical).not.toHaveBeenCalled();
    view.unmount();

    const onUnchecked = vi.fn();
    const view2 = renderNotice(
      <RunListCheckNotice
        showAck
        willReadList
        listCheckCost={cost(0.01)}
        analysisCost="$0.02"
        ackChecked={false}
        onAckChange={onUnchecked}
      />,
    );
    view2.rerender(
      <MemoryRouter>
        <RunListCheckNotice
          showAck
          willReadList
          listCheckCost={cost(0.02)}
          analysisCost="$0.02"
          ackChecked={false}
          onAckChange={onUnchecked}
        />
      </MemoryRouter>,
    );
    expect(onUnchecked).not.toHaveBeenCalled();
  });

  it('negative control: the statement differs between none, saved and modified, and names the saved setup', () => {
    const { rerender } = renderNotice(<RunSetupNotice setup={{ kind: 'saved', name: 'FY2025' }} active={active('FY2025', '2026-12-04T08:00:00Z')} />);
    const saved = screen.getByTestId('run-setup-statement').textContent;
    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'none', name: null }} /></MemoryRouter>);
    const none = screen.getByTestId('run-setup-statement').textContent;
    rerender(<MemoryRouter><RunSetupNotice setup={{ kind: 'modified', name: 'FY2025' }} active={active('FY2025', '2026-12-04T08:00:00Z')} /></MemoryRouter>);
    const modified = screen.getByTestId('run-setup-statement').textContent;
    expect(saved).not.toBe(none);
    expect(saved).not.toBe(modified);
    expect(saved).toContain('FY2025');
  });
});
