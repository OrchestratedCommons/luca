// SPDX-License-Identifier: Apache-2.0
//
// ONE SNAPSHOT, EVERY MOUNT.
//
// THE POINT OF THIS FILE IS WHAT IT DOES *NOT* DO: it does not own state. The obvious approach — a hook that wraps
// `useState(getSavedMapKeyTemplates())` and exposes a `refresh()` — gives every caller its OWN snapshot, so the top-left
// switch strip and the config-sheet management bar would still drift apart the instant either one saved. That version
// would look like consolidation while changing nothing.
//
// `useSyncExternalStore` is what makes the two surfaces read ONE source. The registry emits on every mutation and this
// hook re-reads the cached snapshot; nobody calls a refresh, because there is nothing left to refresh.
//
// The snapshot getter MUST be the cached one. `getSavedMapKeyTemplates()` builds a fresh array per call, and React
// compares snapshots with `Object.is` — handing it the uncached getter would loop forever.

import { useSyncExternalStore } from 'react';
import {
  getSavedMapKeyTemplatesSnapshot,
  subscribeSavedMapKeyTemplates,
  type SavedMapKeyTemplate,
} from './savedMapKeyTemplates';

/** The in-app saved-config registry, live. Every mount sees the same array reference between mutations. */
export function useSavedTemplates(): SavedMapKeyTemplate[] {
  // The third argument is the server snapshot. This app does not server-render, but passing the same cached getter
  // costs nothing and keeps the hook from throwing if it is ever rendered in a non-browser pass.
  return useSyncExternalStore(
    subscribeSavedMapKeyTemplates,
    getSavedMapKeyTemplatesSnapshot,
    getSavedMapKeyTemplatesSnapshot,
  );
}
