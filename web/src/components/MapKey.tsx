// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useId, useRef, useState } from 'react';
import { DomEvent } from 'leaflet';
import { useTranslation } from 'react-i18next';
import type { MapLayer } from '../lib/layerRegistry';
import { efLegendBar, type EfPaletteAnchor } from '../lib/efPalette';
import { confidenceSwatchColor, alertsHighTint, alertsCoarseColor } from '../lib/compositeGrid';
import { DisclosureToggle, sanitizeId } from './DisclosureToggle';
import StrokeStyleControls from './StrokeStyleControls';
import MapKeyTemplateBar from './MapKeyTemplateBar';
import type { MapGroupId } from '../lib/mapGroups';
import type { MapKeyTemplatePatch, TemplateExtras } from '../lib/mapKeyTemplate';
import type { StrokeStyle } from '../lib/mapStrokeStyles';
import { useEdgeScrollCue } from '../lib/useEdgeScrollCue';
// The sort, the colour-selectable predicate and the three template id sets live in lib/ so the template
// subject strip resolves patches against the SAME ordered sets this bar does.
import { isColorSelectable, sortLayersForKey, templateLayerIds } from '../lib/templateLayerIds';

/** Which part of the key a chip sheet hosts. Absent = the whole floating key.
 *  `datasets` lists the dataset versions in use. It is a sheet body like the others, so it renders
 *  through this ONE component rather than growing a second body renderer; the ROWS come from
 *  MapLayers, which is the one holder of the served `vizgrid.layers`. */
export type MapKeySection = 'layers' | 'style' | 'config' | 'datasets';

interface MapKeyProps {
  layers: MapLayer[];
  visible: Record<string, boolean>;
  opacity: Record<string, number>;
  onToggle: (id: string) => void;
  onOpacityChange: (id: string, value: number) => void;
  showPixelBoundaries?: boolean;
  onShowPixelBoundariesChange?: () => void;
  /** User-selected stroke colors per layer id. */
  color?: Record<string, string>;
  onColorChange?: (id: string, hex: string) => void;
  /** The Style sheet's stroke choices and the quick-pick theme pack (MapLayers owns both). */
  stroke?: StrokeStyle;
  onStrokeChange?: (next: StrokeStyle) => void;
  themePack?: readonly string[];
  onThemePackChange?: (next: string[]) => void;
  /** Provided by MapLayers to render the save/load template row. */
  onTemplateLoad?: (patch: MapKeyTemplatePatch) => void;
  /** Current basemap / loss-years / alert-range for SAVE — pass-through to the template bar.
   *  Optional; mounts that own no temporal filters supply none. */
  extras?: TemplateExtras;
  /** The analysis group and parity state of the map this key belongs to (pass-through to the template bar). */
  group?: MapGroupId;
  parityState?: string;
  /** Render ONE section of the key as a chip sheet's content: no header, no collapse, no floating
   *  panel; the chip's open/close is the disclosure. ONE component in both modes, so the rows a
   *  sheet shows cannot drift from the rows the key shows. */
  section?: MapKeySection;
  /** The per-layer disclosure note the row must carry (the row is either DISABLED with the label
   *  text, or stays enabled and reads "partly captured"). One entry per grid layer id (registry
   *  ids, e.g. `pixel-alerts`); absent means the row is the ordinary layer row. */
  layerNotes?: Record<string, { text: string; disabled: boolean }>;
  /** "Show density" (default on), owned by MapLayers beside the paint it changes. Present with the
   *  switch on. */
  showDensity?: boolean;
  onShowDensityChange?: () => void;
  /** The global grid's key rows. Absent with the switch off, and then the key renders the ordinary
   *  layer rows only. */
  vizgridKey?: MapKeyVizgrid;
  /** The EF loss-year legend for the SHOWN range (ascending years, from the caller's range and meta's pool). Present:
   *  the eftcl row carries the year-ticked palette bar. Absent: the row is unchanged. */
  efLegend?: { years: readonly number[]; anchor?: EfPaletteAnchor; latestYear?: number; windowYears?: number };
  /** The Datasets sheet's rows, ALREADY COMPOSED ("TCL: 2026-07-08") by MapLayers, which owns the
   *  served response. This component never re-derives a date or a layer name: a second derivation
   *  would be a second source for the same wire field, and the sheet and the map could disagree
   *  about which version is in use. Absent = the sheet has nothing to list (no response yet).
   *  `latest` marks the `latest_unrecorded` line. It is composed by `lib/datasetVersions.ts`, so the
   *  panel's explanation and the closed chip's signal cannot disagree. */
  datasetsRows?: ReadonlyArray<{ id: string; text: string; latest?: boolean }>;
}

/** The values the vizgrid key rows report. Every string is composed by MapLayers (the ONE component
 *  that owns layer visibility), so the key never re-derives a disclosure from a second reading of
 *  the response. */
export interface MapKeyVizgrid {
  /** The drawn tier: 1 = native (two Alerts rows), > 1 = coarse (one row + square size). */
  factor: number;
  /** The density note naming the visible inexact layers, or null. */
  densityNote: string | null;
  /** Every cell in view is determined. */
  wholeViewMapped: boolean;
}

// The set of layers whose stroke colour the Style sheet sets (the boundary is parcels, the halo is selection)
// lives in lib/templateLayerIds.ts, shared with the template subject strip.

const ALERTS_LAYER_ID = 'pixel-alerts';
const CONFIDENCE_LEVELS: ReadonlyArray<{ labelKey: string; saturation: number }> = [
  { labelKey: 'key.confidenceHighest', saturation: 1.0 },
  { labelKey: 'key.confidenceHigh', saturation: 0.6 },
];

const MapKey: React.FC<MapKeyProps> = ({
  layers,
  visible,
  opacity,
  onToggle,
  onOpacityChange,
  showPixelBoundaries,
  onShowPixelBoundariesChange,
  color,
  onColorChange,
  stroke,
  onStrokeChange,
  themePack,
  onThemePackChange,
  onTemplateLoad,
  extras,
  group,
  parityState,
  section,
  layerNotes,
  showDensity,
  onShowDensityChange,
  vizgridKey,
  efLegend,
  datasetsRows,
}) => {
  const { t } = useTranslation('map');
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [subKeyOpen, setSubKeyOpen] = useState(false);
  const [opacityDraft, setOpacityDraft] = useState<Record<string, string>>({});

  const uid = sanitizeId(useId());
  const bodyId = `${uid}-body`;
  const subKeyBodyId = `${uid}-subkey-body`;

  useEffect(() => {
    const el = rootRef.current;
    if (!el || !DomEvent?.on || !DomEvent?.off || !DomEvent?.stopPropagation) return;

    const dragEvents = 'mousedown touchstart pointerdown dblclick contextmenu';
    DomEvent.on(el, dragEvents, DomEvent.stopPropagation);
    DomEvent.on(el, 'wheel', DomEvent.stopPropagation);

    return () => {
      DomEvent.off(el, dragEvents, DomEvent.stopPropagation);
      DomEvent.off(el, 'wheel', DomEvent.stopPropagation);
    };
  }, []);

  // Resolved with no fallback string — the catalog is the only source of the English text
  // (a fallback would re-admit English into this module).
  const layerLabel = (layer: MapLayer): string => t(layer.labelKey);

  const percentOf = (layer: MapLayer): number => Math.round((opacity[layer.id] ?? layer.fillOpacity ?? 0.7) * 100);

  const parseOpacityPercent = (raw: string): number | null => {
    if (!/^\d+$/.test(raw)) return null;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) return null;
    return parsed;
  };

  const onOpacityEntryChange = (id: string, raw: string): void => {
    setOpacityDraft((prev) => ({ ...prev, [id]: raw }));
    const parsed = parseOpacityPercent(raw);
    if (parsed == null) return;
    onOpacityChange(id, parsed / 100);
  };

  const commitDraft = (id: string): void => {
    setOpacityDraft((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const sorted = sortLayersForKey(layers);

  const hasPixelWindowLayer = layers.some((layer) => layer.type === 'pixel-window');
  const alertsLayer = layers.find((layer) => layer.id === ALERTS_LAYER_ID);
  const alertsAlpha = Math.max(0, Math.min(1, opacity[ALERTS_LAYER_ID] ?? alertsLayer?.fillOpacity ?? 1));

  // `isColorSelectable` is imported from lib/templateLayerIds.ts.
  const selectedColorOf = (layer: MapLayer): string => color?.[layer.id] ?? layer.hue;


  // The edge-scroll cue is shared with the sheet host (lib/useEdgeScrollCue.ts carries its reasoning).
  // In section mode nothing attaches bodyRef, so the hook finds no element and does nothing.
  useEdgeScrollCue(bodyRef, [collapsed, sorted.length]);

  // The Alerts confidence block is the tier's rows and lives DIRECTLY under the "Alerts pixel window"
  // row in whichever surface shows layer rows (the Layers sheet and the floating key). It is the SAME
  // node the Style subkey renders otherwise, never duplicated: the key and the map read one colour
  // source (`alertsSwatchColor` / `alertsHighTint`). With the grid off, `vizgridKey` is absent and the
  // Style sheet keeps its hue & confidence subkey.
  const alertsSwatchColor = alertsLayer
    ? (isColorSelectable(alertsLayer) ? selectedColorOf(alertsLayer) : alertsLayer.hue)
    : null;

  // The Alerts rows SWAP by tier: at native the two confidence colours (Highest = the layer colour,
  // High = `alertsHighTint`: the explicit ALERTS_HIGH_HUE for the default colour, the 0.5 white mix
  // for a custom one); at coarse tiers ONE row in `alertsCoarseColor` (the explicit
  // ALERTS_DENSITY_HUE for the default colour, the custom colour itself otherwise; square size
  // carries density).
  const alertsConfidenceRows = vizgridKey && alertsLayer && alertsSwatchColor && (
    <div className="map-key-alerts-rows" data-vizgrid-alerts-rows={vizgridKey.factor === 1 ? 'native' : 'coarse'}>
      {vizgridKey.factor === 1 ? (
        <>
          <div className="map-key-confidence-row">
            <span
              className="map-key-confidence-swatch"
              style={{ backgroundColor: alertsSwatchColor }}
              aria-hidden="true"
            />
            <span className="map-key-confidence-label">{t('vizgrid.key.alertsHighest')}</span>
          </div>
          <div className="map-key-confidence-row">
            <span
              className="map-key-confidence-swatch"
              style={{ backgroundColor: alertsHighTint(alertsSwatchColor) }}
              aria-hidden="true"
            />
            <span className="map-key-confidence-label">{t('vizgrid.key.alertsHigh')}</span>
          </div>
        </>
      ) : (
        <div className="map-key-confidence-row">
          <span
            className="map-key-confidence-swatch"
            style={{ background: alertsCoarseColor(alertsSwatchColor) }}
            aria-hidden="true"
          />
          <span className="map-key-confidence-label">{t('vizgrid.key.alertsCoarse')}</span>
        </div>
      )}
    </div>
  );

  const rows = sorted.map((layer) => {
    // The note REPLACES the layer's label, because the row carries the disclosure's own words;
    // the toggle is disabled exactly when the layer cannot be drawn at all.
    const note = layerNotes?.[layer.id];
    return (
            <React.Fragment key={layer.id}>
            <div className="map-key-row">
              <input
                className="map-key-toggle"
                type="checkbox"
                checked={!!visible[layer.id]}
                disabled={note?.disabled ?? false}
                onChange={() => onToggle(layer.id)}
                aria-label={note
                  ? `${t('key.toggleLayer', { label: layerLabel(layer) })}: ${note.text}`
                  : t('key.toggleLayer', { label: layerLabel(layer) })}
              />
              {/* A static swatch on every row showing the colour in use; colour is chosen in the Style sheet. */}
              <span
                className="map-key-swatch"
                style={{ backgroundColor: isColorSelectable(layer) ? selectedColorOf(layer) : layer.hue }}
                aria-hidden="true"
              />
              {/* No preview mark: the data is in public production and alerts are first-class. */}
              <span className="map-key-label">{note ? note.text : layerLabel(layer)}</span>
              {layer.type === 'pixel-window' && (
                <span className="map-key-opacity-row">
                  <input
                    className="map-key-opacity"
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={percentOf(layer)}
                    onChange={(event) => onOpacityChange(layer.id, Number(event.target.value) / 100)}
                    aria-label={t('key.layerIntensity', { label: layerLabel(layer) })}
                  />
                  <input
                    className="map-key-opacity-value"
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    value={Object.prototype.hasOwnProperty.call(opacityDraft, layer.id) ? opacityDraft[layer.id] : percentOf(layer)}
                    onChange={(event) => onOpacityEntryChange(layer.id, event.target.value)}
                    onBlur={() => commitDraft(layer.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') commitDraft(layer.id);
                    }}
                    aria-label={t('key.layerIntensityValue', { label: layerLabel(layer) })}
                  />
                  <span className="map-key-opacity-unit" aria-hidden="true">{t('key.percentSuffix')}</span>
                </span>
              )}
            </div>
            {layer.id === ALERTS_LAYER_ID && alertsConfidenceRows}
            {layer.id === 'pixel-eftcl' && efLegend && efLegend.years.length > 0 && (() => {
              const bar = efLegendBar(efLegend.years, efLegend.anchor, efLegend.latestYear, efLegend.windowYears);
              return (
                <div className="map-key-ef-legend" data-ef-legend="">
                  <div className="map-key-ef-caption map-key-confidence-row">{t('key.efLegendCaption')}</div>
                  <div className="map-key-ef-bar" style={{ display: 'flex' }}>
                    {bar.swatches.map((sw) => (
                      <span
                        key={sw.year}
                        data-ef-year={sw.year}
                        data-ef-color={sw.color}
                        style={{ flex: 1, height: 10, backgroundColor: sw.color }}
                        aria-hidden="true"
                      />
                    ))}
                  </div>
                  <div className="map-key-ef-ticks" style={{ display: 'flex' }}>
                    {bar.swatches.map((sw) => (
                      <span key={sw.year} data-ef-tick={bar.ticks.includes(sw.year) ? sw.year : undefined} style={{ flex: 1, fontSize: 10, textAlign: 'center', overflow: 'visible', whiteSpace: 'nowrap' }}>
                        {bar.ticks.includes(sw.year) ? sw.year : ''}
                      </span>
                    ))}
                  </div>
                  {vizgridKey != null && vizgridKey.factor > 1 && showDensity !== false && (
                    <div className="map-key-ef-caption map-key-confidence-row" data-ef-rings-note="">{t('key.efRingsNote')}</div>
                  )}
                </div>
              );
            })()}
            </React.Fragment>
          );
  });

  const boundariesRow = hasPixelWindowLayer && onShowPixelBoundariesChange && (
            <div className="map-key-row map-key-boundaries-row">
              <input
                className="map-key-toggle"
                type="checkbox"
                checked={!!showPixelBoundaries}
                onChange={onShowPixelBoundariesChange}
                aria-label={t('key.showPixelBoundaries')}
              />
              <span className="map-key-label">{t('key.showPixelBoundaries')}</span>
            </div>
          );

  // ── The global grid's key rows. They exist ONLY with the switch on (`vizgridKey`), so with it off
  // the key shows the ordinary rows only. The "Show density" toggle mirrors the "Show cell
  // boundaries" one: MapLayers owns the state and persists it, and the key only reports and toggles it.
  const vizgridRows = vizgridKey && (
    <>
      {onShowDensityChange && (
        <div className="map-key-row map-key-density-row">
          <input
            className="map-key-toggle"
            type="checkbox"
            checked={showDensity ?? true}
            onChange={onShowDensityChange}
            aria-label={t('vizgrid.key.showDensity')}
          />
          <span className="map-key-label">{t('vizgrid.key.showDensity')}</span>
        </div>
      )}
      {/* The legend is a subsection of samples, not a second column of controls. The marks used to sit
          in the SAME column as the layer checkboxes, at the checkbox's own size and outline, so the
          legend read as more toggles. The rows live under their own heading, in a group that holds NO
          input — the "Show density" toggle above stays a real control and stays OUTSIDE this group. */}
      <div className="map-key-legend" role="group" aria-label={t('vizgrid.key.legendTitle')}>
        <div className="map-key-legend-title">{t('vizgrid.key.legendTitle')}</div>
        <div className="map-key-legend-row">
          <span className="map-key-legend-mark map-key-legend-mark--gray" aria-hidden="true" />
          <span className="map-key-label">{t('vizgrid.key.gray')}</span>
        </div>
        <div className="map-key-legend-row">
          <span className="map-key-legend-mark map-key-legend-mark--dashed" aria-hidden="true" />
          <span className="map-key-label">{t('vizgrid.key.edgeLine')}</span>
        </div>
        <div className="map-key-legend-row">
          <span className="map-key-legend-mark map-key-legend-mark--none" aria-hidden="true" />
          <span className="map-key-label">{t('vizgrid.key.insideNeutral')}</span>
        </div>
        {vizgridKey.factor > 1 && (
          <div className="map-key-legend-row">
            {/* The single dot is a multi-layer example: a smaller coloured cell centred inside a
                larger one, so the row SHOWS that a square stacks the layers rather than merely
                naming the share. Both colours are the existing layer tokens (see MapLayers.css);
                the mark is aria-hidden because the label carries the meaning. */}
            <span className="map-key-legend-mark map-key-legend-mark--square" aria-hidden="true">
              <span className="map-key-legend-mark-inner" />
            </span>
            <span className="map-key-label">{t('vizgrid.key.squareSize')}</span>
          </div>
        )}
        {vizgridKey.wholeViewMapped && (
          <div className="map-key-legend-row">
            <span className="map-key-label">{t('vizgrid.key.wholeViewMapped')}</span>
          </div>
        )}
        <div className="map-key-legend-row">
          <span className="map-key-label">{t('vizgrid.key.hoverHint')}</span>
        </div>
        {vizgridKey.densityNote && (
          <div className="map-key-legend-row">
            <span className="map-key-label">{vizgridKey.densityNote}</span>
          </div>
        )}
      </div>
    </>
  );

  // In the Style sheet the hue & confidence key renders EXPANDED and its collapse toggle retires:
  // the chip's own open/close is the disclosure there, and a toggle inside a sheet would be a second one.
  //
  // WITH THE GRID ON the confidence rows are NOT here: they render under the Alerts layer row (see
  // `alertsConfidenceRows`). Style keeps its boundary/halo controls, and the subkey below is the
  // grid-OFF path.
  const renderSubkey = (inSheet: boolean) => vizgridKey
    ? null
    : alertsLayer && (
      <div className="map-key-subkey">
        <div className="map-key-subkey-header">
          <span className="map-key-subkey-title">{t('key.confidenceSubkeyTitle')}</span>
          {!inSheet && (
            <DisclosureToggle
              open={subKeyOpen}
              onToggle={() => setSubKeyOpen((open) => !open)}
              controls={subKeyBodyId}
              labelOpen={t("key.collapseConfidence")}
              labelClosed={t("key.expandConfidence")}
              className="map-key-subkey-toggle"
            />
          )}
        </div>
        <div className="map-key-confidence-disclosure">{t('key.confidenceDisclosure')}</div>
        {(inSheet || subKeyOpen) && (
          <div className="map-key-subkey-body" id={subKeyBodyId}>
            {CONFIDENCE_LEVELS.map((level) => (
              <div key={level.labelKey} className="map-key-confidence-row">
                <span
                  className="map-key-confidence-swatch"
                  style={{ background: confidenceSwatchColor(alertsLayer.hue, level.saturation, alertsAlpha) }}
                  aria-hidden="true"
                />
                <span className="map-key-confidence-label">{t(level.labelKey)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );

  // The boundary line (parcels) and selection halo controls, on every surface whose layers draw them.
  const parcelsLayer = layers.find((layer) => layer.id === 'parcels');
  const selectionLayer = layers.find((layer) => layer.id === 'selection');
  const styleControls = onColorChange && stroke && onStrokeChange && themePack && onThemePackChange
    && (parcelsLayer || selectionLayer) && (
    <StrokeStyleControls
      boundary={parcelsLayer && { color: selectedColorOf(parcelsLayer), onColorChange: (hex) => onColorChange(parcelsLayer.id, hex) }}
      halo={selectionLayer && { color: selectedColorOf(selectionLayer), onColorChange: (hex) => onColorChange(selectionLayer.id, hex) }}
      stroke={stroke}
      onStrokeChange={onStrokeChange}
      themePack={themePack}
      onThemePackChange={onThemePackChange}
    />
  );

  const templateBar = onTemplateLoad && (
            <MapKeyTemplateBar
              visible={visible}
              opacity={opacity}
              showPixelBoundaries={!!showPixelBoundaries}
              color={color ?? {}}
              {...templateLayerIds(layers)}
              onLoad={onTemplateLoad}
              extras={extras}
              stroke={stroke}
              theme={themePack}
              group={group}
              parityState={parityState}
            />
          );

  // One section as a sheet body.
  if (section) {
    return (
      <div className={`map-key-sheet map-key-sheet--${section}`} data-map-key-section={section} ref={rootRef}>
        {section === 'layers' && (
          <>
            {rows}
            {boundariesRow}
            {vizgridRows}
          </>
        )}
        {section === 'style' && (styleControls || renderSubkey(true) ? (
          <>
            {styleControls}
            {renderSubkey(true)}
          </>
        ) : (
          <p className="sheet-host__note">{t('sheet.styleNotPopulated')}</p>
        ))}
        {section === 'config' && templateBar}
        {/* One line per dataset in the served response, in the grid layer order. The rows arrive composed; a
            response with no layers renders the section's own honest note rather than a blank panel. */}
        {section === 'datasets' && (datasetsRows && datasetsRows.length > 0
          ? (
            <div className="map-key-datasets">
              {datasetsRows.map((row) => (
                <div key={row.id} className="map-key-datasets-row">{row.text}</div>
              ))}
              {/* When a line is `latest_unrecorded` the panel explains it ONCE, in the existing
                  `vizgrid.latestInfo` sentence. The predicate is the row flag (the same one the closed
                  chip signals from), so the explanation can never appear without a line that earns it. */}
              {datasetsRows.some((row) => row.latest) && (
                <p className="map-key-datasets-info">{t('vizgrid.latestInfo')}</p>
              )}
            </div>
          )
          : <p className="sheet-host__note">{t('sheet.notPopulated')}</p>)}
      </div>
    );
  }

  return (
    <div
      className={`map-key${collapsed ? ' map-key--collapsed' : ''}`}
      role="group"
      aria-label={t('key.title')}
      ref={rootRef}
    >
      <div className="map-key-header">
        <span className="map-key-title">{t('key.title')}</span>
        <DisclosureToggle
          open={!collapsed}
          onToggle={() => setCollapsed((current) => !current)}
          controls={bodyId}
          labelOpen={t("key.minimize")}
          labelClosed={t("key.expand")}
          className="map-key-collapse-btn"
        />
      </div>

      {!collapsed && (
        <div className="map-key-body" id={bodyId} ref={bodyRef}>
          {rows}
          {boundariesRow}
          {vizgridRows}
          {styleControls}
          {renderSubkey(false)}
          {templateBar}
        </div>
      )}
    </div>
  );
};

export { DisclosureToggle, sanitizeId } from './DisclosureToggle';

export default MapKey;
