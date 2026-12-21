// SPDX-License-Identifier: Apache-2.0
//
// The "?" menu's server reads (app/api/routers/help.py): the About facts and the download links, one user guide page,
// and one license or notice file.

import { fetchJson } from './client';

/** The image builds the Downloads entry links to. */
export type HelpArch = 'amd64' | 'arm64';

/** The platforms of the one-command install scripts (install-luca.ps1, install-luca.sh). */
export type ScriptPlatform = 'windows' | 'mac_linux';

export interface DownloadLink {
  /** null when neither the config file nor the app's built-in default sets a link */
  url: string | null;
  checksum_url: string | null;
}

export interface HelpInfo {
  app_name: string;
  version: string;
  /** the commit the image was built from, or "unknown" */
  build_commit: string;
  beta: boolean;
  license: string;
  contact_email: string;
  /** the license and notice files GET /api/help/legal/{name} serves */
  legal: string[];
  downloads: Record<HelpArch, DownloadLink>;
  /** direct links to the install scripts; null when neither the config file nor the built-in default sets one */
  install_scripts: Record<ScriptPlatform, string | null>;
}

export interface GuidePageRef {
  page: string;
  title: string;
}

export interface GuidePage {
  page: string;
  /** the language the page is in: the requested one, or en when that edition does not have the page */
  lang: string;
  fallback: boolean;
  markdown: string;
  pages: GuidePageRef[];
}

export interface LegalFile {
  name: string;
  format: 'markdown' | 'text';
  content: string;
}

export const getHelpInfo = () => fetchJson<HelpInfo>('/api/help');

export const getGuidePage = (page: string, lang: string) =>
  fetchJson<GuidePage>(`/api/help/guide/${encodeURIComponent(page)}?${new URLSearchParams({ lang }).toString()}`);

export const getLegalFile = (name: string) => fetchJson<LegalFile>(`/api/help/legal/${encodeURIComponent(name)}`);
