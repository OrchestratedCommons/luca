// SPDX-License-Identifier: Apache-2.0

import React from 'react';

export interface DisclosureToggleProps {
  open: boolean;
  onToggle: () => void;
  controls: string;
  labelOpen: string;
  labelClosed: string;
  className: string;
}

export const DisclosureToggle: React.FC<DisclosureToggleProps> = ({
  open,
  onToggle,
  controls,
  labelOpen,
  labelClosed,
  className,
}) => (
  <button
    type="button"
    className={className}
    aria-expanded={open}
    aria-controls={open ? controls : undefined}
    aria-label={open ? labelOpen : labelClosed}
    onClick={onToggle}
  >
    {open ? '▾' : '›'}
  </button>
);

export const sanitizeId = (value: string) => value.replace(/:/g, '-');
