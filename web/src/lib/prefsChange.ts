// SPDX-License-Identifier: Apache-2.0
//
// A notification that a remembered map preference (layer, look) was written. It carries NO state and is not a dirty
// flag: a subscriber re-reads the prefs it cares about. The shape is the active-pointer store's (prefs.ts): a listener
// set, a version snapshot for `useSyncExternalStore`, an emit, and a `storage` listener so another tab's write counts.

type Listener = () => void;

const listeners = new Set<Listener>();
let version = 0;

/** `getSnapshot` for `useSyncExternalStore`: changes exactly when a notification was emitted. */
export function getPrefsChangeVersion(): number {
  return version;
}

/** Subscribe to prefs writes. Returns the unsubscribe, as `useSyncExternalStore` requires. */
export function subscribePrefsChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Bump the version, THEN notify: a listener notified mid-write must read the NEW value. */
export function emitPrefsChange(): void {
  version += 1;
  for (const listener of Array.from(listeners)) listener();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith('lucanalytics.')) emitPrefsChange();
  });
}
