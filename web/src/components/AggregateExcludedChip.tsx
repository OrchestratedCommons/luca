// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import InfoChip from './InfoChip';
import { excludedNoteCounts } from '../lib/aggregateRow';

type AggregateLike = Parameters<typeof excludedNoteCounts>[0];

/** The ⓘ beside an "All locations" total that leaves out locations with errors (renders nothing otherwise). */
const AggregateExcludedChip: React.FC<{ row: AggregateLike }> = ({ row }) => {
  const counts = excludedNoteCounts(row);
  if (!counts) return null;
  return <>{' '}<InfoChip id="aggregate_excluded" values={counts} /></>;
};

export default AggregateExcludedChip;
