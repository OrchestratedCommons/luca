// SPDX-License-Identifier: Apache-2.0

export interface MutableRefLike<T> {
  current: T;
}

export interface StalenessGate {
  activeRequestId(): number;
  isLive(): boolean;
}

export function nextRequestId(ref: MutableRefLike<number>): number {
  ref.current += 1;
  return ref.current;
}

export function makeGate(
  activeIdRef: MutableRefLike<number>,
  liveRef: MutableRefLike<boolean>,
): StalenessGate {
  return {
    activeRequestId: () => activeIdRef.current,
    isLive: () => liveRef.current,
  };
}

export function isCurrent(gate: StalenessGate, requestId: number): boolean {
  return gate.isLive() && gate.activeRequestId() === requestId;
}

export function commitIfCurrent<T>(
  gate: StalenessGate,
  requestId: number,
  value: T,
  commit: (value: T) => void,
): boolean {
  if (!isCurrent(gate, requestId)) {
    return false;
  }

  commit(value);
  return true;
}
