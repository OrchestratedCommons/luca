// SPDX-License-Identifier: Apache-2.0

import type { FieldMapProposal } from '../types/results';

export type GeometrySource = 'point' | 'wkt';

export interface GeometrySourceDetection {
  sources: GeometrySource[];
  effective: GeometrySource | null;
  ambiguous: boolean;
  geometryColumn: string | null;
}

const targetColumn = (proposal: FieldMapProposal, target: string): string | null => {
  const row = proposal.targets.find((entry) => entry.target === target);
  return row?.column ?? null;
};

export const detectGeometrySources = (proposal: FieldMapProposal): GeometrySourceDetection => {
  const latitude = targetColumn(proposal, 'latitude');
  const longitude = targetColumn(proposal, 'longitude');
  const geometry = targetColumn(proposal, 'geometry');

  const sources: GeometrySource[] = [];
  if (latitude && longitude) sources.push('point');
  if (geometry) sources.push('wkt');

  return {
    sources,
    effective: proposal.geometry_source === 'file' ? null : proposal.geometry_source,
    ambiguous: Boolean(latitude && longitude && geometry),
    geometryColumn: geometry,
  };
};
