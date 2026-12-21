// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Marker, Circle } from '../lib/rleaflet';
import { icon } from 'leaflet';
// Leaflet's own marker images, bundled into the build from the installed package: no request to another host.
import markerIcon1x from 'leaflet/dist/images/marker-icon.png';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';

/** The location's centroid marker and 1 km circle, drawn when its geometry is not available. */
export const CentroidFallback: React.FC<{ lat: number; lon: number }> = ({ lat, lon }) => {
  const markerIcon = icon({
    iconUrl: markerIcon1x,
    iconRetinaUrl: markerIcon2x,
    shadowUrl: markerShadow,
    iconSize: [25, 41],
    iconAnchor: [12, 41],
  });
  return (
    <>
      <Marker position={[lat, lon]} icon={markerIcon} />
      <Circle center={[lat, lon]} radius={1000} fillColor="blue" fillOpacity={0.2} color="blue" weight={1} />
    </>
  );
};
