// SPDX-License-Identifier: Apache-2.0
//
// The one modal mechanism of the Dataset sources section (the wizard, the header's Update all / Saved
// setups dialogs, the card's Stop confirmation): role="dialog" + aria-modal, labelled by the caller's ids, the caller's
// heading takes focus on open and whenever `focusKey` changes, Tab stays inside, Esc cancels. The opener restores its
// own focus on close.

import React, { useEffect, useRef } from 'react';

type Props = {
  labelledBy: string;
  testId: string;
  onClose: () => void;
  /** the element that takes focus on open and on every `focusKey` change (a step heading) */
  headingRef: React.RefObject<HTMLElement>;
  focusKey?: string;
  role?: 'dialog' | 'alertdialog';
  className?: string;
  /** the backdrop class (default: the Settings page one; the "?" menu passes its own, as Settings.css loads with that page) */
  backdropClassName?: string;
  data?: Record<string, string>;
  children: React.ReactNode;
};

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), summary, [tabindex="0"]';

const SettingsDialog: React.FC<Props> = ({ labelledBy, testId, onClose, headingRef, focusKey, role = 'dialog', className, backdropClassName = 'settings-wizard-backdrop', data, children }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => { headingRef.current?.focus(); }, [focusKey, headingRef]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !ref.current) return;
    const focusable = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === headingRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const dataAttrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  return (
    <div className={backdropClassName}>
      <div
        ref={ref}
        className={`settings-dialog settings-wizard ${className ?? ''}`.trim()}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        data-testid={testId}
        onKeyDown={onKeyDown}
        {...dataAttrs}
      >
        {children}
      </div>
    </div>
  );
};

export default SettingsDialog;
