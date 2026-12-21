// SPDX-License-Identifier: Apache-2.0
//
// PDF guard, rewritten for the group-following map: the drawer's map follows the raising tab's group, so
// the EF look-back layer may reach it for the EF group; the Post legend must never carry it. The interim PDF hold is
// gone (the report choice replaced it) and the PDF legend source still names no EF layer. Post/Alerts keep the base registry.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import MapLayers from './MapLayers';
import { buildLayerRegistry } from '../lib/layerRegistry';
import { DEFAULT_MAP_GROUP, groupRegistry } from '../lib/mapGroups';

const SRC = (f: string) => readFileSync(resolve(process.cwd(), 'src', f), 'utf-8');

vi.mock('../api/endpoints', () => ({}));

describe('LocationDetailDrawer map chain has no EF look-back layer', () => {
  it('the PDF legend names no EF layer; the interim PDF hold is gone from the drawer chain', () => {
    expect(SRC('lib/pdfLegend.ts')).not.toMatch(/efLayer|efLookback|eftcl|ef_lookback/);
    expect(SRC('components/LocationDetailDrawer.header.tsx')).not.toMatch(/pdfHold|pdfEfHold/);
    expect(SRC('components/LocationDetailDrawer.tsx')).not.toMatch(/pdfHold/);
    expect(SRC('components/LocationDetailDrawer.mapGroup.ts')).not.toMatch(/pdfHold/);
  });

  it('MapLayers with no mapGroup builds no eftcl row; only mapGroup ef adds it', () => {
    const base = render(<I18nextProvider i18n={i18n}><MapLayers surface="location" parityState="production" /></I18nextProvider>);
    expect(base.container.textContent).not.toMatch(/EF look-back/);
    expect(buildLayerRegistry('production').some((l) => l.id === 'pixel-eftcl')).toBe(false);
  });

  it('only the EF path reaches MapLayers with mapGroup ef; no mapGroup = base registry', () => {
    expect(groupRegistry('ef', 'production').some((l) => l.id === 'pixel-eftcl')).toBe(true);
    expect(groupRegistry(DEFAULT_MAP_GROUP, 'production')).toEqual(buildLayerRegistry('production'));
    expect(SRC('components/MapView.tsx')).toMatch(/mapGroup/);
    for (const f of ['components/PostTab.tsx', 'components/AlertsTab.tsx']) expect(SRC(f)).toMatch(/mapGroup="post2020_alerts"/);
    expect(SRC('components/EfTab.tsx')).toMatch(/mapGroup: 'ef'/);
    // The EF drawer gets the same pair as the EF map, and Details closes the map like the sibling tabs.
    expect(SRC('components/EfTab.tsx')).toMatch(/\{\.\.\.efMapProps\}\s*\/>\s*\)\}\s*\{showMap/);
    for (const f of ['components/EfTab.tsx', 'components/PostTab.tsx', 'components/AlertsTab.tsx']) {
      expect(SRC(f), f).toMatch(/const handleDetailsClick[\s\S]*?setShowDetailDrawer\(true\);\s*setShowMap\(false\);/);
    }
  });
});
