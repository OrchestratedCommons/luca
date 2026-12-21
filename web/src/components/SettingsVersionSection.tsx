// SPDX-License-Identifier: Apache-2.0
//
// One dataset's collapsible section in "Versions by dataset". The heading (id
// versions-<gid>, focusable) stays visible when collapsed so "See versions" can focus it; the body stays in the DOM
// with `hidden` and scrolls inside a bounded height when open. "See versions" also expands the section it targets.

import React, { useEffect, useRef, useState } from 'react';

import { SEE_VERSIONS_EVENT, type SeeVersionsDetail } from '../lib/seeVersions';

export interface SettingsVersionSectionProps {
  gid: string;
  cfgKey: string;
  name: string;
  summary: React.ReactNode;
  defaultOpen: boolean;
  children: React.ReactNode;
}

const SettingsVersionSection: React.FC<SettingsVersionSectionProps> = ({
  gid, cfgKey, name, summary, defaultOpen, children,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const heading = useRef<HTMLHeadingElement>(null);
  const userToggled = useRef(false);
  useEffect(() => { if (!userToggled.current) setOpen(defaultOpen); }, [defaultOpen]);
  useEffect(() => {
    const onSee = (e: Event) => {
      const detail = (e as CustomEvent<SeeVersionsDetail>).detail;
      if (detail.cfgKey !== cfgKey) return;
      detail.handled = true;
      setOpen(true);
      heading.current?.scrollIntoView?.({ block: 'start' });
      heading.current?.focus({ preventScroll: true });
    };
    window.addEventListener(SEE_VERSIONS_EVENT, onSee);
    return () => window.removeEventListener(SEE_VERSIONS_EVENT, onSee);
  }, [cfgKey]);
  const bodyId = `versions-body-${gid}`;
  return (
    <>
      <h4 ref={heading} id={`versions-${gid}`} tabIndex={-1} className="settings-version-heading">
        <button
          type="button"
          className="settings-version-section-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          data-testid={`local-section-toggle-${gid}`}
          onClick={() => { userToggled.current = true; setOpen((v) => !v); }}
        >
          {name}
        </button>
      </h4>
      <div className="settings-version-summary">{summary}</div>
      <div id={bodyId} hidden={!open} className="settings-version-body" data-testid={`local-section-body-${gid}`}>
        {children}
      </div>
    </>
  );
};

export default SettingsVersionSection;
