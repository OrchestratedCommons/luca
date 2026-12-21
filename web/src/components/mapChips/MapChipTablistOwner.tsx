// SPDX-License-Identifier: Apache-2.0
//
// The tablist CONTAINER. It renders ONLY the <div role="tablist"> that declares aria-owns. It OWNS
// NO CHILDREN and OWNS NO STATE (the owning surface owns every shared operand and mutates the
// pointer). The individual MapChipTab elements are rendered inside their own zone containers by the
// owning surface (or by the test fixture); this element is NOT an ancestor of any tab — that is the
// exact structural condition aria-owns exists to survive.
//
// aria-owns lists EXACTLY the tab ids, in MAP_CHIP_ORDER, surface-scoped by `uid`.
// aria-label={t('chips.title')} is the accessible name tests select the tablist by — deliberately
// distinct from rail.title, because two widgets sharing one name make the join ambiguous.

import React from 'react';
import { useTranslation } from 'react-i18next';
import { MAP_CHIP_ORDER } from './mapChipOrder';
import { chipTabId } from './chipTabId';
import type { SheetId } from './types';

export interface MapChipTablistOwnerProps {
  /** The surface-instance scope — the SAME sanitizeId(useId()) the surface mints for panelId. */
  uid: string;
  /**
   * TEST-ONLY override of the aria-owns string (negative control / stranding). In production this is
   * always undefined and the string is built from MAP_CHIP_ORDER.
   */
  ariaOwnsOverride?: string | null;
  /** The chips the surface renders; aria-owns names only these, so it never points at a missing element. Default: all. */
  sheets?: readonly SheetId[];
}

const MapChipTablistOwner: React.FC<MapChipTablistOwnerProps> = ({ uid, ariaOwnsOverride, sheets }) => {
  const { t } = useTranslation('map');
  const owns = ariaOwnsOverride === undefined
    ? MAP_CHIP_ORDER.filter((s) => !sheets || sheets.includes(s)).map((s) => chipTabId(uid, s)).join(' ')
    : (ariaOwnsOverride ?? '');
  const ownsProps = ariaOwnsOverride === null
    ? {} // TEST-ONLY: suppress the aria-owns attribute entirely (stranding).
    : { 'aria-owns': owns };
  return (
    <div
      role="tablist"
      aria-label={t('chips.title')}
      {...ownsProps}
    />
  );
};

export default MapChipTablistOwner;
