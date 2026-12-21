// SPDX-License-Identifier: Apache-2.0
//
// The app's one radio-with-help pattern (shared with the Settings source wizard). A radio and its
// label sit on one row; the explanation sits on its own line below, in smaller, muted, indented print, linked to the
// radio by aria-describedby; options are separated by clear space.

import React from 'react';
import '../styles/RadioOption.css';

interface Props {
  /** Base id; the help element's id is `${id}-help` (kept stable for the Settings wizard's tests). */
  id: string;
  name: string;
  checked: boolean;
  onChange: () => void;
  label: React.ReactNode;
  help: React.ReactNode;
  disabled?: boolean;
  testId?: string;
  /** Optional form value carried by the radio input (for example the rerun mode "in_place"/"copy"). */
  value?: string;
  /** Optional node rendered beside the label (for example the wizard's "Recommended" badge). */
  badge?: React.ReactNode;
  /** Marks the help element `data-wizard-help="true"` (the Settings wizard's help-collection marker). */
  helpMarker?: boolean;
}

const RadioOption: React.FC<Props> = ({ id, name, checked, onChange, label, help, disabled, testId, value, badge, helpMarker }) => (
  <div className="radio-option">
    <label className="radio-option-row">
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        value={value}
        aria-describedby={`${id}-help`}
        data-testid={testId}
        onChange={onChange}
      />
      <span className="radio-option-label">{label}</span>
      {badge}
    </label>
    <p className="radio-option-help" id={`${id}-help`} data-wizard-help={helpMarker ? 'true' : undefined}>{help}</p>
  </div>
);

export default RadioOption;
