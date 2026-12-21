// SPDX-License-Identifier: Apache-2.0
//
// The one Clear / Hard-clear alertdialog, built on the one modal mechanism (`SettingsDialog`: its
// `headingRef` focus, Tab trap and Esc cancel). The card's Lists and app-wide dialogs and the
// drawer's Location Hard-clear dialog all render through this component, so the consent flow
// exists once instead of twice.
//
// Cancel takes focus on open: `SettingsDialog` focuses `headingRef` whenever it opens, so the
// CANCEL button is the ref it is handed; the heading is still the dialog's accessible name through
// `aria-labelledby`, so focus and the name stay independent.
//
// Every map-data `{{size}}` goes through the one formatter `storedSizeText` in `lib/sourceCard.ts`,
// which names its `common` keys explicitly so a `map`-bound translator renders the same words.
// `countOptions` stays here: it is the count seam, not a formatter.

import React, { useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import SettingsDialog from './SettingsDialog';

/** i18next types `count` as a number (it drives pluralization). This product's catalogs carry NO plural
 *  suffixes and the map-data counts are locale-formatted STRINGS, so the string rides the same
 *  interpolation slot unchanged — the `tOptions` seam `SettingsLocalData` already declares. */
export const countOptions = (options: Record<string, string>): { count: number } =>
  options as unknown as { count: number };

export interface MapClearDialogProps {
  /** the dialog's visible heading and (through `aria-labelledby`) its accessible name. */
  title: string;
  /** the consent/warning paragraph (`mapData.listsHardWarn`, `mapData.allWarn`); absent on the
   *  Lists dialog's first step, which asks a question rather than warning. */
  message?: string;
  /** the confirm button's label (`vizgridClear.clear` / `vizgridClear.hardClear`). */
  confirmLabel: string;
  /** an optional second action beside Cancel/Confirm — the Lists dialog's "Hard clear…" trigger. */
  extraAction?: { label: string; testId: string; onClick: () => void };
  /** the dialog's `data-testid`; its controls are `<testId>-cancel` / `-confirm` / `-message`. */
  testId: string;
  /** true while the request is in flight: the actions are disabled, never removed. */
  busy?: boolean;
  /** true when the confirm action cannot run yet (the Lists dialog with nothing checked). */
  confirmDisabled?: boolean;
  /** the cancel button's label; absent: the map `vizgridClear.cancel` word. */
  cancelLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
  /** content between the message and the actions (the Lists dialog's checkboxes). */
  children?: React.ReactNode;
}

const MapClearDialog: React.FC<MapClearDialogProps> = ({
  title,
  message,
  confirmLabel,
  extraAction,
  testId,
  busy = false,
  confirmDisabled = false,
  cancelLabel,
  onCancel,
  onConfirm,
  children,
}) => {
  const { t } = useTranslation('map');
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = `${testId}-title`;

  // Portaled to <body>: inline, the dialog's z-index only competes inside the map modal's stacking contexts,
  // so the modal title/close/divider paint above it.
  return createPortal(
    <SettingsDialog
      role="alertdialog"
      labelledBy={titleId}
      testId={testId}
      headingRef={cancelRef}
      focusKey={testId}
      onClose={onCancel}
    >
      <h2 id={titleId} data-testid={`${testId}-heading`}>{title}</h2>
      {message ? (
        <p className="settings-status" data-testid={`${testId}-message`}>{message}</p>
      ) : null}
      {children}
      <div className="settings-wizard-actions">
        <button
          type="button"
          ref={cancelRef}
          data-testid={`${testId}-cancel`}
          disabled={busy}
          onClick={onCancel}
        >
          {cancelLabel ?? t('vizgridClear.cancel')}
        </button>
        {extraAction ? (
          <button
            type="button"
            data-testid={extraAction.testId}
            disabled={busy}
            onClick={extraAction.onClick}
          >
            {extraAction.label}
          </button>
        ) : null}
        <button
          type="button"
          data-testid={`${testId}-confirm`}
          disabled={busy || confirmDisabled}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </SettingsDialog>,
    document.body,
  );
};

export default MapClearDialog;
