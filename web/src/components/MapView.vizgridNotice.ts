// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react';
import type { useVizgridMap } from '../hooks/useVizgridMap';

/** The one-time tier-switch notice, raised when the drawn grid crosses between native and coarse. */
export function useVizgridNotice({
  vizgridOn,
  vizgrid,
  mapZoom,
}: {
  vizgridOn: boolean;
  vizgrid: ReturnType<typeof useVizgridMap>;
  mapZoom: number;
}) {
  // The tier-switch notice. The drawn tier's kind changes at most once per direction per map session; the
  // notice is about the change the reader just saw, raised when a response of the new kind is drawn, never when
  // the zoom merely moves. A crossing observed while a loading/refreshing text shows is deferred until that
  // text clears; a crossing into the zoom floor or an error is dropped and not counted as shown, so a later
  // crossing in that direction may still show it.
  const [vizgridNotice, setVizgridNotice] = useState<'native' | 'coarse' | null>(null);
  const vizgridDrawnKind = vizgridOn && vizgrid.response != null && vizgrid.servedFactor != null
    ? (vizgrid.servedFactor === 1 ? 'native' : 'coarse')
    : null;
  // The precedence lane's own predicate (zoom floor > grid error > loading / refreshing > notice): the two
  // texts that mean 'cells are on their way'.
  const vizgridLoadingText = vizgrid.status === 'loading'
    || (vizgrid.status === 'computing' && vizgrid.refreshing);
  const vizgridNoticeShownRef = useRef({ native: false, coarse: false });
  const vizgridLastKindRef = useRef<'native' | 'coarse' | null>(null);
  const vizgridPendingNoticeRef = useRef<'native' | 'coarse' | null>(null);

  useEffect(() => {
    if (!vizgridOn) return;
    const kind = vizgridDrawnKind;
    if (kind == null) return;
    const previous = vizgridLastKindRef.current;
    if (previous == null) {
      vizgridLastKindRef.current = kind; // the open: the baseline, never a notice
      return;
    }
    if (previous === kind) return; // no crossing
    // DROPPED: the crossing landed in the zoom floor or on an error. It is not shown and not counted, and the
    // baseline does not move, so the next time that tier is drawn the reader still gets the explanation.
    if (vizgrid.status === 'zoom_floor' || vizgrid.status === 'failed') return;
    vizgridLastKindRef.current = kind;
    if (vizgridNoticeShownRef.current[kind]) return;
    if (vizgridLoadingText) {
      vizgridPendingNoticeRef.current = kind; // DEFERRED until the text clears
      return;
    }
    vizgridNoticeShownRef.current[kind] = true;
    setVizgridNotice(kind);
  }, [vizgridOn, vizgridDrawnKind, vizgrid.status, vizgridLoadingText]);

  useEffect(() => {
    if (!vizgridOn) return;
    const pending = vizgridPendingNoticeRef.current;
    if (pending == null) return;
    if (vizgridLoadingText) return;
    vizgridPendingNoticeRef.current = null;
    if (vizgrid.status === 'zoom_floor' || vizgrid.status === 'failed') return; // DROPPED
    if (vizgridNoticeShownRef.current[pending]) return;
    vizgridNoticeShownRef.current[pending] = true;
    setVizgridNotice(pending);
  }, [vizgridOn, vizgrid.status, vizgridLoadingText]);

  // The notice shows for 8 s or until the next zoom.
  useEffect(() => {
    if (vizgridNotice == null) return;
    const timer = window.setTimeout(() => setVizgridNotice(null), 8000);
    return () => window.clearTimeout(timer);
  }, [vizgridNotice]);

  useEffect(() => {
    setVizgridNotice(null);
    vizgridPendingNoticeRef.current = null;
  }, [mapZoom]);

  return { vizgridNotice, vizgridLoadingText };
}
