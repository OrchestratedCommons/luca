// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react';
import { sameYears } from './MapView.helpers';

/** The EF tab's look-back layer, as the tab hands it to the map: `years` is the DEFAULT range (the EF window of the
 *  year the tab shows, already clipped to the pool) and `pool` is meta's `ef_lookback.years`. */
export interface EfLookbackProp {
  years: number[];
  pool: number[];
}

/**
 * The map-local EF look-back range. It is seeded from the prop's default and re-seeded when the default changes (the
 * tab's year select), unless the user has edited the range in the map; opening the map or changing its location
 * starts untouched. The same "user touched" rule the loss years follow (MapView.tsx seed effect).
 */
export function useEfLookbackRange(
  efLookback: EfLookbackProp | undefined,
  isOpen: boolean,
  locationId: number | undefined,
) {
  const seed = efLookback?.years ?? [];
  const [years, setYears] = useState<number[]>(() => [...seed]);
  const touchedRef = useRef(false);
  const prevOpenRef = useRef(false);
  const prevLocRef = useRef<number | null>(null);
  const seedKey = seed.join(',');
  const present = efLookback != null;
  useEffect(() => {
    if (!present) return;
    const opened = isOpen && !prevOpenRef.current;
    const locChanged = isOpen && prevLocRef.current !== (locationId ?? null);
    prevOpenRef.current = isOpen;
    prevLocRef.current = locationId ?? null;
    if (!isOpen) return;
    if (opened || locChanged) touchedRef.current = false;
    if (!touchedRef.current) setYears((prev) => (sameYears(prev, seed) ? prev : [...seed]));
    // `seed` is read through `seedKey`: the array identity changes every render, its content does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, locationId, seedKey, present]);
  const onChange = (next: number[]) => {
    touchedRef.current = true;
    setYears(next);
  };
  return { years, onChange };
}
