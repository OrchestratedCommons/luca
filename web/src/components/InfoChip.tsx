// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useRef, useState } from 'react';
import { markEscapeHandled } from '../hooks/useModalFocus';
import { useTranslation } from 'react-i18next';
import { INFO_REGISTRY, InfoKey } from '../lib/infoRegistry';
import {
  driverDescription,
  driverLabel,
  driversResearchValidationPending,
} from '../lib/driverDisplay';
import { useDriverLabels } from '../lib/meta';
import '../styles/InfoChip.css';

interface InfoChipProps {
  id: InfoKey;
  label?: string;
  /** Interpolation values for the registry entry's body copy (e.g. counts); the title takes none. */
  values?: Record<string, string | number>;
}

const InfoChip: React.FC<InfoChipProps> = ({ id, label, values }) => {
  const { t, i18n } = useTranslation('common');
  const apiDriverLabels = useDriverLabels();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const entry = INFO_REGISTRY[id];

  // Per-driver chips resolve title/body from the catalog by enum key.
  const driverKey = id.startsWith('driver_') ? id.slice('driver_'.length) : null;

  // Non-driver chips read the key off the registry, with no `defaultValue`: a default
  // would put English back into this module and duplicate the source of truth. Driver
  // chips have no registry titleKey by design (their copy lives only in
  // `drivers.<key>.label`).
  const title = driverKey
    ? driverLabel(t, driverKey, apiDriverLabels)
    : t(entry.titleKey);

  let bodies: string[] = driverKey
    ? [driverDescription(t, driverKey)].filter(Boolean)
    : (entry?.bodyKeys ?? []).map((k) => String(values ? t(k, values) : t(k)));

  // The provisional / Research-validation-pending marker, derived from
  // `_meta.controlledVocab`: never hardcoded per language, absent in `en`.
  if (id === 'drivers_group' && driversResearchValidationPending(i18n, i18n.language)) {
    bodies = [...bodies, String(t('drivers.provisionalNotice'))];
  }

  useEffect(() => {
    if (!open) return;

    const onMouseDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        markEscapeHandled(event);
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!entry) return null;

  return (
    <span className="info-chip-container" ref={rootRef}>
      <button
        type="button"
        className="info-chip-badge"
        aria-label={label ?? title ?? t('actions.moreInfo')}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(prev => !prev);
        }}
      >
        ⓘ
      </button>

      {open && (
        <div className="info-chip-popover" role="dialog">
          <div className="info-bubble">
            {title && <strong className="info-chip-title">{title}</strong>}
            {bodies.map((paragraph, index) => (
              <p key={index}>{paragraph}</p>
            ))}
          </div>
          <button
            type="button"
            className="btn-close-popover"
            aria-label={t('actions.close')}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
            }}
          >
            ×
          </button>
        </div>
      )}
    </span>
  );
};

export default InfoChip;
