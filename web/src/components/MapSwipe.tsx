// SPDX-License-Identifier: Apache-2.0
//
// The A/B swipe's two pieces. SwipeClip mounts inside the map (it needs the Leaflet map) and keeps
// the B pane clipped at the seam through every pan and zoom. SwipeSeam is map chrome over the map
// box: a zero-width seam (a 1px line marks the clip edge) and a grip that tracks it. The grip is a
// slider: keyboard 5% steps, Home/End, and pointer drag. A is left of the seam, B is right. The grip
// rides one gap above the persistent bottom-left stack, below sheets, and carries the two dates;
// nothing crosses the map centre.

import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useMap } from '../lib/rleaflet';
import { applySwipeClip } from '../lib/swipeClip';

export const SWIPE_PANE = 'luc-swipe-b';
const VIEW_EVENTS = 'move zoom viewreset resize';

export function SwipeClip({ fraction }: { fraction: number }) {
  const map = useMap();
  useEffect(() => {
    const m = map as unknown as { on?: unknown; off?: unknown; getPane?: unknown };
    if (typeof m.on !== 'function' || typeof m.off !== 'function' || typeof m.getPane !== 'function') return undefined;
    const pane = map.getPane(SWIPE_PANE);
    const run = () => applySwipeClip(map, pane, fraction);
    run();
    map.on(VIEW_EVENTS, run);
    return () => {
      map.off(VIEW_EVENTS, run);
      if (pane) pane.style.clip = '';
    };
  }, [map, fraction]);
  return null;
}

const clampSeam = (v: number) => Math.min(100, Math.max(0, Math.round(v)));

export function SwipeSeam({ seam, onSeamChange, labelA, labelB }: {
  seam: number;
  onSeamChange: (next: number) => void;
  labelA: string;
  labelB: string;
}) {
  const { t } = useTranslation('map');
  const gripRef = useRef<HTMLDivElement>(null);
  const fromPointer = (clientX: number) => {
    const host = gripRef.current?.parentElement;
    if (!host) return;
    const r = host.getBoundingClientRect();
    if (r.width > 0) onSeamChange(clampSeam(((clientX - r.left) / r.width) * 100));
  };
  return (
    <>
      <div className="map-swipe-seam" style={{ left: `${seam}%` }} aria-hidden="true" />
      <div
        ref={gripRef}
        className="map-swipe-grip"
        role="slider"
        tabIndex={0}
        aria-label={t('compare.grip')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={seam}
        aria-valuetext={t('compare.gripValue', { a: seam, b: 100 - seam })}
        style={{ '--seam': `${seam}%` } as React.CSSProperties}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            onSeamChange(clampSeam(seam - 5));
          } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            onSeamChange(clampSeam(seam + 5));
          } else if (e.key === 'Home') {
            e.preventDefault();
            onSeamChange(0);
          } else if (e.key === 'End') {
            e.preventDefault();
            onSeamChange(100);
          }
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) fromPointer(e.clientX);
        }}
        onPointerUp={(e) => {
          e.currentTarget.releasePointerCapture?.(e.pointerId);
        }}
      >
        {t('compare.gripText', { a: labelA, b: labelB })}
      </div>
    </>
  );
}
