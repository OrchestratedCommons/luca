// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DomEvent } from 'leaflet';
import type { BasemapId } from '../lib/basemaps';
import { DisclosureToggle, sanitizeId } from './DisclosureToggle';

export interface BasemapSelectorOption {
  id: BasemapId;
  label: string;
  disabledReason?: string | null;
}

export interface BasemapSelectorProps {
  options: BasemapSelectorOption[];
  activeLayer: BasemapId;
  onSelect: (id: BasemapId) => void;
  /** Render the provider list open, in the flow, with no disclosure toggle. The Basemap & comparison sheet
   *  passes it: a disclosure inside a chip panel would put every provider two taps away. */
  expanded?: boolean;
}

const SATELLITE_OPTION_ID = 'satellite';

const BasemapSelector: React.FC<BasemapSelectorProps> = ({ options, activeLayer, onSelect, expanded = false }) => {
  const { t } = useTranslation('map');
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const menuOpen = expanded || open;
  const uid = sanitizeId(useId());
  const menuId = `${uid}-menu`;

  const optionLabel = (option: BasemapSelectorOption): string => (
    option.id === SATELLITE_OPTION_ID
      ? t('selector.satellite', { defaultValue: option.label })
      : option.id === 'light'
        ? t('selector.light', { defaultValue: option.label })
        : option.label
  );

  const activeLabel = useMemo(() => {
    const active = options.find((option) => option.id === activeLayer);
    if (!active || active.id === 'osm') return t('selector.streetsOsm');
    return optionLabel(active);
  }, [activeLayer, options, t]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || !DomEvent?.on || !DomEvent?.off || !DomEvent?.stopPropagation) return;

    const DRAG_EVENTS = 'mousedown touchstart pointerdown dblclick contextmenu';
    DomEvent.on(el, DRAG_EVENTS, DomEvent.stopPropagation);
    DomEvent.on(el, 'wheel', DomEvent.stopPropagation);

    return () => {
      DomEvent.off(el, DRAG_EVENTS, DomEvent.stopPropagation);
      DomEvent.off(el, 'wheel', DomEvent.stopPropagation);
    };
  }, []);

  return (
    <div
      className={`basemap-selector${expanded ? ' basemap-selector--expanded' : ''}`}
      role="group"
      aria-label={t('selector.ariaLabel')}
      ref={rootRef}
    >
      <div className="basemap-selector-header">
        <span className="basemap-selector-title">{t('selector.ariaLabel')}</span>
        {!expanded && (
          <>
            <DisclosureToggle
              open={open}
              onToggle={() => setOpen((curr) => !curr)}
              controls={menuId}
              labelOpen={t('selector.collapseMenu')}
              labelClosed={t('selector.expandMenu')}
              className="basemap-selector-toggle"
            />
            <span className="basemap-selector-current">{activeLabel}</span>
          </>
        )}
      </div>

      {menuOpen && (
        <div className="basemap-selector-menu" id={menuId} role={expanded ? undefined : 'menu'}>
          {options.map((option) => {
            const disabled = option.disabledReason === 'budget';
            const label = optionLabel(option);
            return (
              <button
                key={option.id}
                type="button"
                className={`basemap-selector-option${activeLayer === option.id ? ' is-active' : ''}`}
                aria-pressed={activeLayer === option.id}
                aria-disabled={disabled || undefined}
                disabled={disabled}
                title={disabled ? t('selector.tileBudget', { name: label }) : undefined}
                onClick={() => {
                  if (disabled) return;
                  onSelect(option.id);
                  setOpen(false);
                }}
              >
                <span>{label}</span>
                {disabled && (
                  <span className="basemap-selector-budget-note">
                    {t('selector.tileBudget', { name: label })}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default BasemapSelector;
