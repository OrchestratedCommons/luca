// SPDX-License-Identifier: Apache-2.0

// The upload-job lifecycle of the new-list form: polling the job, resuming a persisted job after
// a reload, and cancel / halt / commit / discard.

import { useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { TFunction } from 'i18next';
import { ApiError } from '../api/client';
import {
  commitUpload,
  discardUpload,
  getLists,
  getUploadJobStatus,
  haltUpload,
  isUploadError,
} from '../api/endpoints';
import { keyOf, parseSourceCrsError, toCrsEvent } from '../lib/crsDeclaration';
import type { CrsEvent } from '../lib/crsDeclaration';
import type { GeometrySubject } from '../lib/geomSelection';
import { issueSubject } from '../lib/requestSubject';
import { clearPendingUploadJobId, getPendingUploadJobId } from '../lib/uploadSession';
import type { UploadError, UploadJobStatus, UploadResult } from '../types/results';
import { isReviewComplete } from './NewListShell.views';

const POLL_MS = 1000;

export type UploadFlowStatus =
  | 'idle'
  | 'uploading'
  | 'analysing'
  | 'awaiting_commit'
  | 'committing'
  | 'success'
  | 'error';

export interface UploadJobDeps {
  t: TFunction;
  liveSubjectRef: MutableRefObject<GeometrySubject>;
  setStatus: Dispatch<SetStateAction<UploadFlowStatus>>;
  setJobStatus: Dispatch<SetStateAction<UploadJobStatus | null>>;
  setResult: Dispatch<SetStateAction<UploadResult | null>>;
  setUploadError: Dispatch<SetStateAction<UploadError | null>>;
  setSoftNote: Dispatch<SetStateAction<string | null>>;
  dispatchCrs: Dispatch<CrsEvent>;
  /** The note shown after a running upload is cancelled by the user. */
  canceledNote: string;
}

export const useUploadJob = ({
  t,
  liveSubjectRef,
  setStatus,
  setJobStatus,
  setResult,
  setUploadError,
  setSoftNote,
  dispatchCrs,
  canceledNote,
}: UploadJobDeps) => {
  const pollTimerRef = useRef<number | null>(null);
  const pollGenerationRef = useRef(0);
  const retryRef = useRef(0);
  const jobIdRef = useRef<string | null>(null);
  const crsRequestByJobRef = useRef<Map<string, ReturnType<typeof issueSubject>>>(new Map());

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const invalidatePollGeneration = () => {
    pollGenerationRef.current += 1;
  };

  const dropJobReference = (jobId: string) => {
    clearPendingUploadJobId();
    crsRequestByJobRef.current.delete(jobId);
    if (jobIdRef.current === jobId) {
      jobIdRef.current = null;
    }
  };

  useEffect(() => () => stopPolling(), []);

  const normalizeUploadError = (err: unknown): UploadError => (isUploadError(err)
    ? err
    : err instanceof ApiError
      ? { status: err.status, code: `HTTP_${err.status}`, message: err.message, detail: {} }
      : {
        status: 0,
        code: 'NETWORK_ERROR',
        // `err.message` is runtime/browser-supplied and stays verbatim; only the
        // frontend-authored fallback is localized.
        message: err instanceof Error ? err.message : t('upload.detail.uploadFailed'),
        detail: {},
      });

  const applyNormalizedError = (normalized: UploadError, issuedFor?: ReturnType<typeof issueSubject>) => {
    setUploadError(normalized);
    dispatchCrs(toCrsEvent(parseSourceCrsError(normalized), issuedFor));
  };

  const applyError = (err: unknown, issuedFor?: ReturnType<typeof issueSubject>) => {
    applyNormalizedError(normalizeUploadError(err), issuedFor);
  };

  const discardSupersededCrsPollResponse = (
    jobId: string,
    stale: UploadError,
    issuedFor: ReturnType<typeof issueSubject>,
  ) => {
    const issuedKey = keyOf(issuedFor.issuedFor);
    const liveKey = keyOf(liveSubjectRef.current);
    console.warn('[NewListShell] Discarded superseded CRS poll response', {
      jobId,
      code: stale.code,
      reason: 'issuedFor_mismatch',
      issuedFor: issuedKey,
      liveSubject: liveKey,
    });
    setUploadError(stale);
    setStatus((prev) => (
      prev === 'analysing' || prev === 'awaiting_commit' || prev === 'uploading'
        ? 'error'
        : prev
    ));
    setJobStatus(null);
    stopPolling();
    dropJobReference(jobId);
  };

  const toResultFromStatus = async (s: UploadJobStatus): Promise<UploadResult | null> => {
    if (!s.list_id) return null;
    const lists = await getLists();
    const row = lists.find((x) => x.list_id === s.list_id);
    if (!row) return null;
    return {
      ...row,
      run_id: s.run_id,
      locations_ok: s.locations_ok,
      locations_error: s.locations_error,
    };
  };

  const pollOnce = async (): Promise<boolean> => {
    const jid = jobIdRef.current;
    if (!jid) return false;

    const generation = pollGenerationRef.current;
    const superseded = (): boolean => (
      jobIdRef.current !== jid || pollGenerationRef.current !== generation
    );

    try {
      const next = await getUploadJobStatus(jid);
      if (superseded()) return false;
      retryRef.current = 0;
      setJobStatus(next);

      if (next.state === 'awaiting_commit') {
        if (!isReviewComplete(next)) return true;
        stopPolling();
        setStatus('awaiting_commit');
        return false;
      }

      if (next.state === 'done') {
        stopPolling();
        try {
          const hydrated = await toResultFromStatus(next);
          if (superseded()) return false;
          if (hydrated) {
            setResult(hydrated);
            setStatus('success');
          } else {
            setUploadError({ status: 500, code: 'INTERNAL', message: t('upload.detail.committedListMissing'), detail: {} });
            setStatus('error');
          }
        } catch (err) {
          if (superseded()) return false;
          setUploadError(normalizeUploadError(err));
          setStatus('error');
        } finally {
          if (!superseded()) {
            dropJobReference(jid);
            setJobStatus(null);
          }
        }
        return false;
      }

      if (next.state === 'error') {
        const polledError: UploadError = {
          status: 400,
          code: next.code || 'INTERNAL',
          message: next.message || '',
          detail: next.detail || {},
        };

        const parsed = parseSourceCrsError(polledError);
        const issuedFor = crsRequestByJobRef.current.get(jid);

        if (parsed && issuedFor && keyOf(issuedFor.issuedFor) !== keyOf(liveSubjectRef.current)) {
          discardSupersededCrsPollResponse(jid, polledError, issuedFor);
          return false;
        }

        if (superseded()) return false;
        applyNormalizedError(polledError, issuedFor);
        setStatus('error');
        setJobStatus(null);
        stopPolling();
        dropJobReference(jid);
        return false;
      }

      return true;
    } catch (err) {
      if (superseded()) return false;

      if (err instanceof ApiError && err.status === 404) {
        // The server's own `err.message` is deliberately discarded here: this
        // detail is frontend-authored, so it is localized.
        setUploadError({ status: 404, code: 'HTTP_404', message: t('upload.detail.uploadUnavailable'), detail: {} });
        setStatus('error');
        setJobStatus(null);
        stopPolling();
        dropJobReference(jid);
        return false;
      }

      retryRef.current += 1;
      if (retryRef.current >= 5) {
        const normalized = normalizeUploadError(err);
        const parsed = parseSourceCrsError(normalized);
        const issuedFor = crsRequestByJobRef.current.get(jid);

        if (parsed && issuedFor && keyOf(issuedFor.issuedFor) !== keyOf(liveSubjectRef.current)) {
          discardSupersededCrsPollResponse(jid, normalized, issuedFor);
          return false;
        }

        if (superseded()) return false;
        applyNormalizedError(normalized, issuedFor);
        setStatus('error');
        setJobStatus(null);
        stopPolling();
        dropJobReference(jid);
        return false;
      }

      return true;
    }
  };

  const startPolling = () => {
    stopPolling();
    pollTimerRef.current = window.setInterval(() => {
      void pollOnce();
    }, POLL_MS);
  };

  useEffect(() => {
    if (jobIdRef.current) return;
    const persistedJobId = getPendingUploadJobId();
    if (!persistedJobId) return;

    jobIdRef.current = persistedJobId;
    setStatus('analysing');
    void (async () => {
      const shouldContinue = await pollOnce();
      if (shouldContinue) startPolling();
    })();
  }, []);

  const onCancelRunning = async () => {
    const runningJobId = jobIdRef.current;
    if (!runningJobId) return;

    try {
      const ack = await discardUpload(runningJobId);
      if (ack.state === 'discarded') {
        invalidatePollGeneration();
        setStatus('idle');
        setSoftNote(canceledNote);
        setJobStatus(null);
        stopPolling();
        dropJobReference(runningJobId);
        return;
      }
      await pollOnce();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setSoftNote(t('upload.cancelConflict'));
        await pollOnce();
        return;
      }
      applyError(err);
      setStatus('error');
    }
  };

  const onHaltRunning = async () => {
    if (!jobIdRef.current) return;
    try {
      await haltUpload(jobIdRef.current);
      setSoftNote(t('upload.halting'));
      const shouldContinue = await pollOnce();
      if (shouldContinue) startPolling();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setSoftNote(t('upload.haltConflict'));
        await pollOnce();
        return;
      }
      applyError(err);
      setStatus('error');
    }
  };

  const onCommit = async () => {
    const currentJobId = jobIdRef.current;
    if (!currentJobId) return;

    setStatus('committing');
    setUploadError(null);
    try {
      const res = await commitUpload(currentJobId);
      setResult(res);
      setStatus('success');
      setJobStatus(null);
      stopPolling();
      dropJobReference(currentJobId);
    } catch (err) {
      applyError(err);
      setStatus('error');
    }
  };

  const onDiscardAtReview = async () => {
    const currentJobId = jobIdRef.current;
    if (!currentJobId) return;

    try {
      await discardUpload(currentJobId);
      invalidatePollGeneration();
      setStatus('idle');
      setSoftNote(t('upload.discarded'));
      setJobStatus(null);
      stopPolling();
      dropJobReference(currentJobId);
    } catch (err) {
      applyError(err);
      setStatus('error');
    }
  };

  return {
    jobIdRef,
    crsRequestByJobRef,
    stopPolling,
    invalidatePollGeneration,
    dropJobReference,
    applyError,
    pollOnce,
    startPolling,
    onCancelRunning,
    onHaltRunning,
    onCommit,
    onDiscardAtReview,
  };
};
