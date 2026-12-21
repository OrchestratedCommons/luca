// SPDX-License-Identifier: Apache-2.0
//
// The memory bounds carry one source literal each, mirroring app/runtime_settings.py: the OS
// reserve is default | overlay, the read-only app minimum default | config.
// The type half is checked by `tsc -b` (npm run build): each @ts-expect-error line must stay an error.

import type { AppMinSource, BoundSource, MemorySettingsUpdate } from './results';

describe('memory bound source literals and the reserve clear op', () => {
  it('the app minimum takes default | config and the reserve default | overlay, never the other one', () => {
    const minimum: AppMinSource[] = ['default', 'config'];
    const reserve: BoundSource[] = ['default', 'overlay'];
    // @ts-expect-error — the app minimum never comes from the overlay
    const overlayMinimum: AppMinSource = 'overlay';
    // @ts-expect-error — the OS reserve never comes from config.yaml
    const configReserve: BoundSource = 'config';
    expect([...minimum, ...reserve, overlayMinimum, configReserve]).toHaveLength(6);
  });

  it('the PUT body carries the reserve clear op beside the host-limit one', () => {
    const body: MemorySettingsUpdate = { clear_os_reserve: true, clear_host_limit: true };
    expect(body.clear_os_reserve).toBe(true);
  });
});
