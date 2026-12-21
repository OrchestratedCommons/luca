// SPDX-License-Identifier: Apache-2.0

import type { TFunction } from 'i18next';
import type { VizGateState, VizStatusValue } from '../types/results';

export function isMeasured(state: VizStatusValue | null | undefined): state is 'Complete' {
  return state === 'Complete';
}

export type NonMeasuredState = Exclude<VizStatusValue, 'Complete'> | null | undefined;

// Keyed on the gate-state-only subtype: the two reserved empties (out_of_coverage / sub_pixel)
// carry a label ONLY once something discriminates them; nothing produces them yet
// and no message is invented for them.
const WIRE_STATE_KEY: Record<Exclude<VizGateState, 'Complete'>, string> = {
  Idle: 'wire.state.idle',
  Requested: 'wire.state.requested',
  Processing: 'wire.state.processing',
  Failed: 'wire.state.failed',
  Stale: 'wire.state.stale',
};

const GATE_STATES: ReadonlySet<VizGateState> = new Set<VizGateState>([
  'Idle', 'Requested', 'Processing', 'Complete', 'Failed', 'Stale',
]);

function isGateState(state: VizStatusValue): state is Exclude<VizGateState, 'Complete'> {
  // 'Complete' is excluded because it is a measured state and has no label here.
  return state !== 'Complete' && (GATE_STATES as ReadonlySet<VizStatusValue>).has(state);
}

export function wireStateLabel(t: TFunction, state: NonMeasuredState): string {
  // Reserved (unwired) values are not gate states, so they fall through to the unavailable
  // token rather than being rendered with an invented gate message.
  const key =
    state == null
      ? 'wire.state.unavailable'
      : isGateState(state)
        ? WIRE_STATE_KEY[state]
        : 'wire.state.unavailable';
  return t(key, { ns: 'common' });
}
