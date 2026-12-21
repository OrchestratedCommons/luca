// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { installCommands } from './installCommands';

describe('installCommands', () => {
  it('Mac or Linux: curl to a file, then bash; verify shows the SHA-256 first', () => {
    const c = installCommands('mac_linux', 'https://example.test/install-luca.sh');
    expect(c).toEqual({
      run: "curl -fsSL 'https://example.test/install-luca.sh' -o install-luca.sh && bash install-luca.sh",
      verify: [
        "curl -fsSL 'https://example.test/install-luca.sh' -o install-luca.sh && shasum -a 256 install-luca.sh",
        'bash install-luca.sh',
      ],
    });
  });

  it('Windows: Invoke-WebRequest to a file (PowerShell 5.1 and 7), then the documented run line', () => {
    const c = installCommands('windows', 'https://example.test/install-luca.ps1');
    expect(c?.run).toBe(
      "Invoke-WebRequest -UseBasicParsing 'https://example.test/install-luca.ps1' -OutFile install-luca.ps1; "
        + 'powershell -ExecutionPolicy Bypass -File .\\install-luca.ps1',
    );
    expect(c?.verify[0]).toBe(
      "Invoke-WebRequest -UseBasicParsing 'https://example.test/install-luca.ps1' -OutFile install-luca.ps1; "
        + '(Get-FileHash .\\install-luca.ps1 -Algorithm SHA256).Hash.ToLower()',
    );
    expect(c?.verify[1]).toBe('powershell -ExecutionPolicy Bypass -File .\\install-luca.ps1');
  });

  it('gives no command for a URL that is not https or could leave the quotes', () => {
    for (const url of [
      'http://example.test/install-luca.sh',
      "https://example.test/a'b.sh",
      'https://example.test/a b.sh',
      'https://example.test/$(id).sh',
      'https://example.test/a;b.sh',
    ]) {
      expect(installCommands('mac_linux', url)).toBeNull();
      expect(installCommands('windows', url)).toBeNull();
    }
  });
});
