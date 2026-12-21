// SPDX-License-Identifier: Apache-2.0

// web/src/components/AllLocationsMapButton.tsx
//
// Raises the all-locations PERUSAL map (boundaries only + click-to-identify). No metrics,
// no export, no analysis trigger, and therefore no export guard: there is nothing to
// refuse. From a location's name card the user can open that location's map or its details; the tab owns
// that state (hooks/useAllLocationsJump.ts) and passes it here. Without those props the button is self-contained.

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import MapView from './MapView';
import { ErrorBoundary, MapOverlayErrorFallback } from './ErrorBoundary';
import type { OverlayJump, AllLocationsView } from '../hooks/useAllLocationsJump';

interface AllLocationsMapButtonProps {
  listId: string;
  selectedLocationId: number | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  initialView?: AllLocationsView | null;
  onOpenLocationMap?: OverlayJump;
  onOpenLocationDetails?: OverlayJump;
}

const AllLocationsMapButton: React.FC<AllLocationsMapButtonProps> = ({
  listId,
  selectedLocationId,
  open: openProp,
  onOpenChange,
  initialView,
  onOpenLocationMap,
  onOpenLocationDetails,
}) => {
  const { t } = useTranslation('map');
  const [openLocal, setOpenLocal] = useState(false);
  const open = openProp ?? openLocal;
  const setOpen = onOpenChange ?? setOpenLocal;

  return (
    <>
      <button
        className="download-button"
        type="button"
        data-testid="all-locations-map-button"
        onClick={() => setOpen(true)}
      >
        {t('actions.viewAllLocations')}
      </button>
      {open && (
        <ErrorBoundary fallback={() => <MapOverlayErrorFallback onClose={() => setOpen(false)} />}>
          <MapView
            listId={listId}
            kind="polygons"
            isOpen
            onClose={() => setOpen(false)}
            selectedLocationId={selectedLocationId}
            surface="overlay"
            {...(initialView != null ? { initialView } : {})}
            {...(onOpenLocationMap ? { onOpenLocationMap } : {})}
            {...(onOpenLocationDetails ? { onOpenLocationDetails } : {})}
          />
        </ErrorBoundary>
      )}
    </>
  );
};

export default AllLocationsMapButton;
