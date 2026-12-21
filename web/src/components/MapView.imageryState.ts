// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { todayIso } from '../lib/temporalGranularity';

/**
 * The imagery period state for time A and time B of the swipe comparison, and the seam position.
 *
 * Day-granularity providers are driven by a `dates` window rather than a `ym`; the day value defaults to today
 * so selecting such a provider is enough to draw something. Whether the comparison shows at all derives from the
 * provider's capability, never from a second switch. The divider opens on an applied pair: A and B both set,
 * which only the Apply button or a loaded configuration does.
 */
export function useImageryState() {
  const [imageryYm, setImageryYm] = useState<string | null>(null);
  const [imageryAsOf, setImageryAsOf] = useState<string>(() => todayIso());
  const [imageryYear, setImageryYear] = useState<string | null>(null);
  const [compareOn, setCompareOn] = useState(false);
  // The PENDING pair the Time A / Time B pickers edit while Compare is on, each in the provider's period format.
  // null means untouched: the picker then shows the applied value. Nothing reads these but the pickers and Apply;
  // the map and a saved configuration read the applied A / B states above.
  const [pendingA, setPendingA] = useState<string | null>(null);
  const [pendingB, setPendingB] = useState<string | null>(null);
  const [imageryYmB, setImageryYmB] = useState<string | null>(null);
  const [imageryYearB, setImageryYearB] = useState<string | null>(null);
  const [imageryAsOfB, setImageryAsOfB] = useState<string | null>(null);
  // The seam position, as A's share in percent.
  const [swipeSeam, setSwipeSeam] = useState(50);
  return {
    imageryYm, setImageryYm,
    imageryAsOf, setImageryAsOf,
    imageryYear, setImageryYear,
    compareOn, setCompareOn,
    pendingA, setPendingA,
    pendingB, setPendingB,
    imageryYmB, setImageryYmB,
    imageryYearB, setImageryYearB,
    imageryAsOfB, setImageryAsOfB,
    swipeSeam, setSwipeSeam,
  };
}

export type ImageryState = ReturnType<typeof useImageryState>;
