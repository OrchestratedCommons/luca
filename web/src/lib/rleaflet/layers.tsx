// SPDX-License-Identifier: Apache-2.0

import * as L from 'leaflet';
import type { GeoJsonObject } from 'geojson';
import { useLeafletLayer } from './context';

function withPane<T extends object>(options: T, paneName: string | undefined): T & { pane?: string } {
  if (!paneName) return options;
  return { ...options, pane: paneName };
}

function latLngEqual(a: L.LatLngExpression, b: L.LatLngExpression): boolean {
  const left = L.latLng(a);
  const right = L.latLng(b);
  return left.lat === right.lat && left.lng === right.lng && left.alt === right.alt;
}

function boundsEqual(a: L.LatLngBoundsExpression, b: L.LatLngBoundsExpression): boolean {
  return L.latLngBounds(a as [L.LatLngExpression, L.LatLngExpression])
    .equals(L.latLngBounds(b as [L.LatLngExpression, L.LatLngExpression]));
}

function shallowEqualRecords(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;

  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!Object.is(a[key], b[key])) return false;
  }

  return true;
}

export interface TileLayerProps {
  url: string;
  attribution?: string;
  maxNativeZoom?: number;
  maxZoom?: number;
  eventHandlers?: L.LeafletEventHandlerFnMap;
}

export function tileLayerOptions(props: TileLayerProps, paneName?: string): L.TileLayerOptions {
  return withPane(
    {
      ...(props.attribution !== undefined ? { attribution: props.attribution } : {}),
      ...(props.maxNativeZoom !== undefined ? { maxNativeZoom: props.maxNativeZoom } : {}),
      ...(props.maxZoom !== undefined ? { maxZoom: props.maxZoom } : {}),
    },
    paneName,
  );
}

export function TileLayer(props: TileLayerProps) {
  useLeafletLayer<L.TileLayer, TileLayerProps>({
    props,
    createLayer: (next, paneName) => L.tileLayer(next.url, tileLayerOptions(next, paneName)),
    updateLayer: (layer, prev, next) => {
      if (
        prev.attribution !== next.attribution
        || prev.maxNativeZoom !== next.maxNativeZoom
        || prev.maxZoom !== next.maxZoom
      ) {
        return 'recreate';
      }

      if (prev.url !== next.url) {
        layer.setUrl(next.url);
      }

      return undefined;
    },
    getEventHandlers: (next) => next.eventHandlers,
  });

  return null;
}

export interface MarkerProps {
  position: L.LatLngExpression;
  icon?: L.Icon | L.DivIcon;
}

export function markerOptions(props: MarkerProps, paneName?: string): L.MarkerOptions {
  return withPane(
    {
      ...(props.icon !== undefined ? { icon: props.icon } : {}),
    },
    paneName,
  );
}

export function Marker(props: MarkerProps) {
  useLeafletLayer<L.Marker, MarkerProps>({
    props,
    createLayer: (next, paneName) => L.marker(next.position, markerOptions(next, paneName)),
    updateLayer: (layer, prev, next) => {
      if (!latLngEqual(prev.position, next.position)) {
        layer.setLatLng(next.position);
      }
      if (prev.icon !== next.icon && next.icon) {
        layer.setIcon(next.icon);
      }
      return undefined;
    },
  });

  return null;
}

export interface CircleProps {
  center: L.LatLngExpression;
  radius: number;
  fillColor?: string;
  fillOpacity?: number;
  color?: string;
  weight?: number;
}

export function circleOptions(props: CircleProps, paneName?: string): L.CircleMarkerOptions {
  return withPane(
    {
      radius: props.radius,
      ...(props.fillColor !== undefined ? { fillColor: props.fillColor } : {}),
      ...(props.fillOpacity !== undefined ? { fillOpacity: props.fillOpacity } : {}),
      ...(props.color !== undefined ? { color: props.color } : {}),
      ...(props.weight !== undefined ? { weight: props.weight } : {}),
    },
    paneName,
  );
}

export function Circle(props: CircleProps) {
  useLeafletLayer<L.Circle, CircleProps>({
    props,
    createLayer: (next, paneName) => L.circle(next.center, circleOptions(next, paneName)),
    updateLayer: (layer, prev, next) => {
      if (!latLngEqual(prev.center, next.center)) {
        layer.setLatLng(next.center);
      }
      if (prev.radius !== next.radius) {
        layer.setRadius(next.radius);
      }

      if (
        prev.fillColor !== next.fillColor
        || prev.fillOpacity !== next.fillOpacity
        || prev.color !== next.color
        || prev.weight !== next.weight
      ) {
        layer.setStyle({
          ...(next.fillColor !== undefined ? { fillColor: next.fillColor } : {}),
          ...(next.fillOpacity !== undefined ? { fillOpacity: next.fillOpacity } : {}),
          ...(next.color !== undefined ? { color: next.color } : {}),
          ...(next.weight !== undefined ? { weight: next.weight } : {}),
        });
      }

      return undefined;
    },
  });

  return null;
}

export interface GeoJSONProps {
  data: unknown;
  style?: L.PathOptions;
}

export function geoJSONOptions(props: GeoJSONProps, paneName?: string): L.GeoJSONOptions {
  return withPane(
    {
      ...(props.style !== undefined ? { style: props.style } : {}),
    },
    paneName,
  );
}

export function GeoJSON(props: GeoJSONProps) {
  useLeafletLayer<L.GeoJSON, GeoJSONProps>({
    props,
    createLayer: (next, paneName) => L.geoJSON(next.data as GeoJsonObject, geoJSONOptions(next, paneName)),
    updateLayer: (layer, prev, next) => {
      if (prev.data !== next.data) {
        return 'recreate';
      }

      if (prev.style !== next.style) {
        if (next.style) {
          layer.setStyle(next.style);
        } else {
          return 'recreate';
        }
      }

      return undefined;
    },
  });

  return null;
}

/** Rectangle is a Polyline underneath, so its path options are PolylineOptions: PathOptions plus
 *  `smoothFactor` / `noClip`. The composite grid passes `smoothFactor: 0` so a cell paints exactly
 *  its rounded projected bounds (Leaflet's default 1.0 simplifies a 1 px-sided rectangle away). */
export interface RectanglePathOptions extends L.PolylineOptions {
  renderer?: L.Renderer;
}

export interface RectangleProps {
  bounds: L.LatLngBoundsExpression;
  /** A rectangle cut out of this one (the path is then a ring). Absent = a plain rectangle. */
  hole?: L.LatLngBoundsExpression;
  pathOptions?: RectanglePathOptions;
  renderer?: L.Renderer;
}

function rectanglePathOptions(pathOptions: RectanglePathOptions | undefined): L.PolylineOptions {
  if (!pathOptions) return {};

  const { renderer: _ignoredRenderer, ...leafletPathOptions } = pathOptions;
  return leafletPathOptions;
}

/** A bounds as one ring, in the corner order `L.Rectangle` itself uses. */
function boundsRing(bounds: L.LatLngBoundsExpression): L.LatLng[] {
  const b = L.latLngBounds(bounds as [L.LatLngExpression, L.LatLngExpression]);
  return [b.getSouthWest(), b.getNorthWest(), b.getNorthEast(), b.getSouthEast()];
}

/** Set the rectangle's shape: its bounds, or its bounds with `hole` cut out (the canvas fills even-odd). */
function setRectangleShape(layer: L.Rectangle, props: RectangleProps): void {
  if (props.hole) layer.setLatLngs([boundsRing(props.bounds), boundsRing(props.hole)]);
  else layer.setBounds(L.latLngBounds(props.bounds as [L.LatLngExpression, L.LatLngExpression]));
}

function holeEqual(a: L.LatLngBoundsExpression | undefined, b: L.LatLngBoundsExpression | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return boundsEqual(a, b);
}

export function rectangleOptions(props: RectangleProps, paneName?: string): L.PolylineOptions {
  return withPane(
    {
      ...rectanglePathOptions(props.pathOptions),
      ...(props.renderer !== undefined ? { renderer: props.renderer } : {}),
    },
    paneName,
  );
}

export function Rectangle(props: RectangleProps) {
  useLeafletLayer<L.Rectangle, RectangleProps>({
    props,
    createLayer: (next, paneName) => {
      const layer = L.rectangle(next.bounds, rectangleOptions(next, paneName));
      if (next.hole) setRectangleShape(layer, next);
      return layer;
    },
    updateLayer: (layer, prev, next) => {
      if (prev.renderer !== next.renderer) {
        return 'recreate';
      }

      if (!holeEqual(prev.hole, next.hole)) {
        setRectangleShape(layer, next);
      } else if (!boundsEqual(prev.bounds, next.bounds)) {
        if (next.hole) setRectangleShape(layer, next);
        else layer.setBounds(next.bounds);
      }

      const prevPath = rectanglePathOptions(prev.pathOptions) as Record<string, unknown>;
      const nextPath = rectanglePathOptions(next.pathOptions) as Record<string, unknown>;

      if (!shallowEqualRecords(prevPath, nextPath)) {
        if (prevPath.className !== nextPath.className) {
          return 'recreate';
        }
        layer.setStyle(nextPath as L.PathOptions);
      }

      return undefined;
    },
  });

  return null;
}
