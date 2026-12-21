// SPDX-License-Identifier: Apache-2.0
import type { LocalDataEntry, LocalDataResponse, VizListRef } from './results';

// The version home on the Local data payload. Its own file because `results.ts` is over
// the file-size cap. Every field is always sent; `null` is the statement, never a missing key.
export type VersionDateKind = 'manifest_updatetime' | 'copied' | 'first_cached';

export interface VersionRow {
  key: string;
  date: string | null;
  date_kind: VersionDateKind | null;
  current: boolean;
  wri: { latest: boolean; listed_at: string | null } | null;
  /** the Lists placed on this version */
  lists: VizListRef[];
  /** entry ids of its local copies */
  copies: string[];
}

export interface DatasetVersions {
  cfg_key: string;
  map_layer: string | null;
  /** the dataset has a source set (a location new runs read); an unset dataset is quiet; null = could not be read */
  configured: boolean | null;
  current_listed: boolean;
  versions: VersionRow[];
  lists_unrecorded: VizListRef[];
}

export interface VersionedLocalDataEntry extends LocalDataEntry {
  identity: string;
  version_key: string;
  /** the Lists that read this copy (the delete consent's per-copy set) */
  users: VizListRef[];
}

export interface VersionedLocalDataResponse extends Omit<LocalDataResponse, 'entries'> {
  entries: VersionedLocalDataEntry[];
  lists_state: 'ok' | 'unknown';
  datasets: DatasetVersions[];
}
