// SPDX-License-Identifier: Apache-2.0
//
// The shared statement of the Global Settings a new list or a run reads: none, Latest (manifest), a saved setup,
// a dated setup, or a setup changed by hand since it was loaded. It also holds the one list-read cost line,
// local-copy caption and acknowledgement text rule both run doors use. It only reads and states; it never writes
// a setting, opens a dialog or calls a profile write endpoint. Dates come from the profile list read; a missing
// or mismatched date is named as not recorded, never guessed.

import React, { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { day } from '../lib/dataUsed';
import { getLocale } from '../lib/i18n';
import { LATEST_PROFILE } from '../lib/profileSwitch';
import { formatCostUsdBound } from '../lib/s3Reads';
import type { ProfileActive, RerunListCheckCost, RunSetup } from '../types/results';

type T = (key: string, opts?: Record<string, unknown>) => string;

/** The one list-read cost statement: the formatted maximum, or the named unknown-cost line when absent. */
export function listCheckCostText(t: T, cost: RerunListCheckCost | null | undefined): string {
  if (cost === null || cost === undefined) return t('rerun.costListCheckUnknown');
  return t('rerun.costListCheck', { cost: formatCostUsdBound(cost.max_cost_usd, getLocale()) });
}

/** The one acknowledgement text rule shared by the run dialog and the new-list page. */
export function listCheckAckText(
  t: T,
  opts: {
    willReadList?: boolean;
    listCheckCost?: RerunListCheckCost | null;
    localMayBill?: boolean;
    analysisCost?: string;
  },
): string {
  const cost = opts.listCheckCost;
  if (opts.willReadList && cost !== null && cost !== undefined) {
    const checkCost = formatCostUsdBound(cost.max_cost_usd, getLocale());
    const analysisCost = opts.analysisCost ?? t('rerun.analysisCostUnknown');
    return opts.localMayBill
      ? t('rerun.ackLatestLocal', { checkCost, analysisCost })
      : t('rerun.ackWithListCheck', { checkCost, analysisCost });
  }
  return t('rerun.ack');
}

export type ListCheckNoticeProps = {
  willReadList?: boolean;
  listCheckCost?: RerunListCheckCost | null;
  showCost?: boolean;
  showCaption?: boolean;
  showAck?: boolean;
  localMayBill?: boolean;
  analysisCost?: string;
  ackChecked?: boolean;
  onAckChange?: (checked: boolean) => void;
  ackTestId?: string;
  costTestId?: string;
  captionTestId?: string;
  /** The door is reloading the preview: keep the rule mounted and show only the updating line. */
  updating?: boolean;
  /** The door holds a stale preview it is not showing: keep the rule mounted but render nothing. */
  hidden?: boolean;
};

/** The shared list-read cost line, local-copy caption and acknowledgement text for one run door. */
export const RunListCheckNotice: React.FC<ListCheckNoticeProps> = ({
  willReadList = false,
  listCheckCost = null,
  showCost = false,
  showCaption = false,
  showAck = false,
  localMayBill = false,
  analysisCost,
  ackChecked = false,
  onAckChange,
  ackTestId = 'rerun-ack',
  costTestId = 'rerun-list-check-cost',
  captionTestId = 'rerun-list-check-caption',
  updating = false,
  hidden = false,
}) => {
  const { t } = useTranslation('lists');
  const shownText = [
    showCost ? listCheckCostText(t, listCheckCost) : null,
    showAck ? listCheckAckText(t, { willReadList, listCheckCost, localMayBill, analysisCost }) : null,
  ].filter((part): part is string => part !== null).join('\n');
  const previousShownText = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousShownText.current;
    if (previous !== null && previous !== shownText && ackChecked) {
      onAckChange?.(false);
    }
    previousShownText.current = shownText;
  });

  if (hidden) return null;
  if (updating) {
    return <p className="rerun-updating" data-testid="rerun-estimate-updating">{t('rerun.estimateUpdating')}</p>;
  }
  if (!showCost && !showCaption && !showAck) return null;
  return (
    <>
      {showCost ? (
        <p data-testid={costTestId}>{listCheckCostText(t, listCheckCost)}</p>
      ) : null}
      {showCaption ? (
        <p className="rerun-hint" data-testid={captionTestId}>{t('rerun.latest.captionLocalCheck')}</p>
      ) : null}
      {showAck ? (
        <label className="rerun-ack">
          <input
            type="checkbox"
            checked={ackChecked}
            onChange={(e) => onAckChange?.(e.target.checked)}
            data-testid={ackTestId}
          />
          {listCheckAckText(t, { willReadList, listCheckCost, localMayBill, analysisCost })}
        </label>
      ) : null}
    </>
  );
};

type Props = ListCheckNoticeProps & {
  setup?: RunSetup | null;
  /** The active profile entry from the profile list read, used only when its name matches the setup's name. */
  active?: ProfileActive | null;
  /** "newList" states what a new list uses; "dialog" states what this run uses. */
  surface?: 'newList' | 'dialog';
  /** The dialog's run-only switch state. Ignored on the new-list surface (it has no switch). */
  switched?: boolean;
};

const NONE_SETUP: RunSetup = { kind: 'none', name: null };

const RunSetupNotice: React.FC<Props> = ({
  setup,
  active,
  surface = 'newList',
  switched = false,
  ...listCheckProps
}) => {
  const { t } = useTranslation('lists');
  const tc = (key: string, opts?: Record<string, unknown>) => t(key, { ns: 'common', ...(opts ?? {}) });
  const current = setup ?? NONE_SETUP;
  const rawName = current.name ?? '';
  const appliedLatest = current.kind === 'latest';
  const isLatest = appliedLatest || rawName === LATEST_PROFILE;
  const displayName = isLatest ? tc('dataUsed.latestProfile') : rawName;
  const nameMatches = Boolean(rawName && active && active.name === rawName);
  const loadedDate = (nameMatches ? day(active?.applied_at) : null) ?? t('rerun.notRecorded');
  const asOfDate = nameMatches && active?.as_of ? (day(active.as_of) ?? t('rerun.notRecorded')) : null;
  const dated = asOfDate !== null && current.kind !== 'none' && current.kind !== 'modified';

  let statement: string;
  if (surface === 'dialog') {
    if (appliedLatest) {
      statement = t('rerun.latest.statusOnByGlobal');
    } else if (switched) {
      statement = t('rerun.latest.statusOn');
    } else if (current.kind === 'none') {
      statement = t('rerun.latest.statusOff');
    } else if (current.kind === 'modified') {
      statement = t('rerun.latest.statusOffModified', { name: displayName, date: loadedDate });
    } else if (dated) {
      statement = t('rerun.latest.statusOffDated', { name: displayName, asOf: asOfDate, date: loadedDate });
    } else {
      statement = t('rerun.latest.statusOffSetup', { name: displayName, date: loadedDate });
    }
  } else if (current.kind === 'none') {
    statement = t('runSetup.none');
  } else if (current.kind === 'modified') {
    statement = t('runSetup.modified', { name: displayName, date: loadedDate });
  } else if (dated) {
    statement = t('runSetup.dated', { name: displayName, asOf: asOfDate, date: loadedDate });
  } else if (appliedLatest) {
    statement = t('runSetup.latest', { name: displayName, date: loadedDate });
  } else {
    statement = t('runSetup.saved', { name: displayName, date: loadedDate });
  }

  const hint = t('runSetup.changeHint');
  const linkLabel = `${tc('nav.settings')} > ${tc('settings.sourcesTitle')}`;
  const linkAt = hint.indexOf(linkLabel);
  const changeHint = linkAt >= 0 ? (
    <p className="rerun-change-hint" data-testid="run-setup-change-hint">
      {hint.slice(0, linkAt)}
      <Link to="/settings">{linkLabel}</Link>
      {hint.slice(linkAt + linkLabel.length)}
    </p>
  ) : (
    <p className="rerun-change-hint" data-testid="run-setup-change-hint">
      <Link to="/settings">{hint}</Link>
    </p>
  );

  const hasListCheck = Boolean(
    listCheckProps.showCost || listCheckProps.showCaption || listCheckProps.showAck,
  );

  return (
    <div
      className="run-setup-notice"
      data-testid="run-setup-notice"
      data-kind={current.kind}
      data-name={current.name ?? ''}
      data-surface={surface}
      data-switched={switched ? 'true' : 'false'}
    >
      <p data-testid="run-setup-statement" className={surface === 'dialog' && (switched || appliedLatest) ? 'rerun-status rerun-status-on' : 'rerun-status'}>
        {statement}
      </p>
      {surface === 'dialog' && appliedLatest ? (
        <p className="rerun-hint" data-testid="run-setup-latest-follow">{t('rerun.latest.latestSettingsFollow')}</p>
      ) : null}
      {surface === 'dialog' && switched && !appliedLatest ? (
        <p className="rerun-hint" data-testid="run-setup-turn-off">{t('rerun.latest.turnOffHint')}</p>
      ) : null}
      {hasListCheck ? <RunListCheckNotice {...listCheckProps} /> : null}
      {surface === 'newList' ? changeHint : null}
    </div>
  );
};

export default RunSetupNotice;
