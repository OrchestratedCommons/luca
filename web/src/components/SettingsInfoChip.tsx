// SPDX-License-Identifier: Apache-2.0
//
// The Settings info chip, shared by the Memory section and the "Local data" section (one chip mechanism;
// Settings.tsx mounts the sections, so importing the chip from there would be circular). A real button (in the
// tab order) that toggles a role=note panel, one open at a time.
//
// idPrefix defaults to the string memory, so the memory-chip-ID and memory-chip-panel-ID ids and testids
// are memory-prefixed unless a section passes its own prefix.

import React from 'react';

export type SettingsInfoChipProps = {
  id: string;
  ariaLabel: string;
  text: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  idPrefix?: string;
};

const SettingsInfoChip: React.FC<SettingsInfoChipProps> = ({
  id,
  ariaLabel,
  text,
  open,
  onToggle,
  idPrefix = 'memory',
}) => {
  const panelId = `${idPrefix}-chip-panel-${id}`;
  return (
    <span className="settings-chip-wrap">
      <button
        type="button"
        className="settings-chip"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={panelId}
        data-testid={`${idPrefix}-chip-${id}`}
        onClick={onToggle}
      >
        ?
      </button>
      {open ? (
        <span id={panelId} role="note" className="settings-chip-panel" data-testid={panelId}>
          {text}
        </span>
      ) : null}
    </span>
  );
};

export default SettingsInfoChip;
