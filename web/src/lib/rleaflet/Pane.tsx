// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { PaneContext, useMap } from './context';

interface PaneProps {
  name: string;
  style?: CSSProperties;
  children?: ReactNode;
}

export function Pane({ name, style, children }: PaneProps) {
  const map = useMap();
  const [paneReady, setPaneReady] = useState(false);

  useEffect(() => {
    const pane = map.getPane(name) ?? map.createPane(name);

    if (style?.zIndex !== undefined) {
      pane.style.zIndex = String(style.zIndex);
    }

    setPaneReady(true);

    return () => {
      setPaneReady(false);
    };
  }, [map, name, style?.zIndex]);

  if (!paneReady) return null;

  return <PaneContext.Provider value={name}>{children}</PaneContext.Provider>;
}
