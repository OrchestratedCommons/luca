// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { useTranslation } from 'react-i18next';

interface KeySheetPortalProps {
  geometry: unknown;
  section: 'layers' | 'style' | 'config' | 'datasets';
  setNode: (node: HTMLDivElement | null) => void;
}

/**
 * The node a sheet's content is portalled into. MapLayers owns the state (layer rows, key sections, the served
 * response's layers) and portals the section into this node. No geometry means no MapLayers, so the honest note.
 */
export const KeySheetPortal: React.FC<KeySheetPortalProps> = ({ geometry, section, setNode }) => {
  const { t } = useTranslation('map');
  return geometry ? (
    <div ref={setNode} className="sheet-host__portal" data-sheet-portal={section} />
  ) : (
    <p className="sheet-host__note">{t('sheet.notPopulated')}</p>
  );
};
