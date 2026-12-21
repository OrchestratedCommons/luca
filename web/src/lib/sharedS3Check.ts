// SPDX-License-Identifier: Apache-2.0
//
// The ONE check of the shared AWS key per Settings page load (the wizard's Next was grayed out for ~7 s on every
// Change, because each open re-ran POST /api/settings/credentials/s3/check — a Credential Manager read plus STS).
// The page starts the check once, in the background, when it loads; every wizard reuses the
// result; the check runs again only when the credential changes (a save or delete on the Credentials panel, or a key
// typed and used in a wizard). `ensure()` starts a check only when no result exists and none is running (the page's
// check failed), so a wizard never waits on a check it did not need.

import { useCallback, useEffect, useRef, useState } from 'react';

import { checkS3Credential } from '../api/endpoints';
import type { S3CredentialCheckResult } from '../types/results';

export interface SharedS3Check {
  /** the last result for the credential in use; null while none has settled */
  result: S3CredentialCheckResult | null;
  /** a check is running */
  pending: boolean;
  /** the last check could not complete (transport error); a wizard treats the key as not working */
  failed: boolean;
  /** start a check only when no result exists and none is running */
  ensure: () => void;
  /** the credential changed: forget the result and check again */
  recheck: () => void;
  /** a result the page obtained another way for the SAME credential (the AWS card's check of the key in use) */
  record: (result: S3CredentialCheckResult) => void;
}

export const useSharedS3Check = (): SharedS3Check => {
  const [result, setResult] = useState<S3CredentialCheckResult | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  // a generation per credential: a check started before a change never overwrites the newer answer
  const generation = useRef(0);
  const running = useRef(false);
  const settled = useRef(false);

  const run = useCallback(() => {
    const gen = generation.current;
    running.current = true;
    setPending(true);
    checkS3Credential()
      .then((r) => {
        if (gen !== generation.current) return;
        settled.current = true;
        setResult(r ?? null);
        setFailed(!r);
      })
      .catch(() => {
        if (gen !== generation.current) return;
        settled.current = false;
        setResult(null);
        setFailed(true);
      })
      .finally(() => {
        if (gen !== generation.current) return;
        running.current = false;
        setPending(false);
      });
  }, []);

  const ensure = useCallback(() => {
    if (running.current || settled.current) return;
    run();
  }, [run]);

  const recheck = useCallback(() => {
    generation.current += 1;
    settled.current = false;
    setResult(null);
    setFailed(false);
    run();
  }, [run]);

  const record = useCallback((r: S3CredentialCheckResult) => {
    generation.current += 1;
    running.current = false;
    settled.current = true;
    setPending(false);
    setFailed(false);
    setResult(r);
  }, []);

  // ONE check per page load, in the background
  useEffect(() => { ensure(); }, [ensure]);

  return { result, pending, failed, ensure, recheck, record };
};
