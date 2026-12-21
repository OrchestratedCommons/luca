// SPDX-License-Identifier: Apache-2.0
//
// The copy-paste commands of the Downloads dialog for an install script at a configured URL: one command that
// downloads the script and runs it, and a "verify first" pair (download and show the SHA-256, then run).
// The script goes into the current folder, as in the user guide. The commands are shell code, never translated:
// they are built from their tokens.

import type { ScriptPlatform } from '../api/help';

export type InstallCommands = { run: string; verify: [string, string] };

// A URL that could break out of the quotes of a shell command gets no command (the config check rejects it too).
const SAFE_URL = /^https:\/\/[^\s'"`$;&|<>\\]+$/;

const cmd = (...tokens: string[]): string => tokens.join(' ');

export function installCommands(platform: ScriptPlatform, url: string): InstallCommands | null {
  if (!SAFE_URL.test(url)) return null;
  const quoted = `'${url}'`;
  if (platform === 'windows') {
    const file = 'install-luca.ps1';
    const get = cmd('Invoke-WebRequest', '-UseBasicParsing', quoted, '-OutFile', file);
    const run = cmd('powershell', '-ExecutionPolicy', 'Bypass', '-File', `.\\${file}`);
    const hash = ['(', cmd('Get-FileHash', `.\\${file}`, '-Algorithm', 'SHA256'), ')', '.Hash', '.ToLower()'].join('');
    return { run: `${get}; ${run}`, verify: [`${get}; ${hash}`, run] };
  }
  const file = 'install-luca.sh';
  const get = cmd('curl', '-fsSL', quoted, '-o', file);
  const run = cmd('bash', file);
  return { run: cmd(get, '&&', run), verify: [cmd(get, '&&', 'shasum', '-a', '256', file), run] };
}
