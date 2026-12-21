// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { ACCEPT } from '../components/NewListShell';
import { backendUploadExtensions } from '../test/backendFormatSources';

const acceptSet = (): Set<string> => new Set(
  ACCEPT
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0),
);

describe('upload accept parity', () => {
  it('frontend ACCEPT remains a superset of backend registered extensions', () => {
    const frontend = acceptSet();
    const backend = backendUploadExtensions();
    const missing = backend.filter((ext) => !frontend.has(ext));

    expect(
      missing,
      `frontend ACCEPT is missing backend extension(s): ${missing.join(', ') || '(none)'}\n`
      + `frontend=${JSON.stringify(Array.from(frontend).sort())}\n`
      + `backend=${JSON.stringify(backend)}`,
    ).toEqual([]);
  });
});
