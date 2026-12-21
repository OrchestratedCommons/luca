// SPDX-License-Identifier: Apache-2.0

// The PDF button as a choice menu (one integrated report, or a standalone report per analytic group), built on the
// one anchored menu surface (RowMenu). It decides nothing: which entries exist and which are disabled arrive as props.

import React, { useRef, useState } from 'react';
import RowMenu from './RowMenu';
import type { ReportChoice } from '../lib/pdfReportChoice';

export interface PdfReportChoiceEntry {
  choice: ReportChoice;
  label: string;
  disabled: boolean;
  /** The reason a disabled entry is unavailable (shown as its title). */
  reason?: string;
}

interface PdfReportChoiceMenuProps {
  /** The trigger's label ("Download PDF"). */
  buttonLabel: string;
  entries: PdfReportChoiceEntry[];
  onChoose: (choice: ReportChoice) => void;
  /** The whole control is disabled (a report is being made, or the host holds it). */
  disabled: boolean;
  ariaDescribedBy?: string;
}

const PdfReportChoiceMenu: React.FC<PdfReportChoiceMenuProps> = ({
  buttonLabel,
  entries,
  onChoose,
  disabled,
  ariaDescribedBy,
}) => {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button
        ref={anchorRef}
        className="download-button"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        aria-describedby={ariaDescribedBy}
        data-testid="pdf-report-button"
        onClick={() => setOpen((o) => !o)}
      >
        {buttonLabel}
      </button>
      {open && !disabled && (
        <RowMenu anchor={anchorRef.current} onClose={() => setOpen(false)}>
          {entries.map((e) => (
            <button
              key={e.choice}
              role="menuitem"
              type="button"
              disabled={e.disabled}
              title={e.disabled ? e.reason : undefined}
              data-testid={`pdf-report-choice-${e.choice}`}
              onClick={() => {
                setOpen(false);
                onChoose(e.choice);
              }}
            >
              {e.label}
            </button>
          ))}
        </RowMenu>
      )}
    </>
  );
};

export default PdfReportChoiceMenu;
