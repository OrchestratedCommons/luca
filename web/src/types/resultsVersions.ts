// SPDX-License-Identifier: Apache-2.0
import type { DatasetVersionOrigin } from './results';

export interface DatasetVersionItem {
  version_id: string;
  cfg_key: string;
  origin: DatasetVersionOrigin;
  state: 'ready' | 'scanning' | 'scan_failed' | 'remote';
  entry_name?: string | null;
  upstream_location?: string | null;
  hash?: string | null;
  updatetime?: string | null;
  local_path?: string | null;
  copied_at?: string | null;
  size?: number | null;
  files?: number | null;
  local_fingerprint?: string | null;
  mtime_min?: string | null;
  mtime_max?: string | null;
  provenance_note?: string | null;
  error_code?: string | null;
  created_at?: string | null;
  version_date?: string | null;
  date_kind?: 'manifest_updatetime' | 'copied' | null;
  managed: boolean;
  under_root: boolean;
}
