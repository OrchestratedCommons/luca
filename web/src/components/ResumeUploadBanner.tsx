// SPDX-License-Identifier: Apache-2.0

// Resume affordance for an upload interrupted by a hard refresh.
// App.tsx's redirect lands every hard refresh on "/", so this banner is the re-entry
// point back into /lists/new, where NewListShell's EXISTING mount-resume effect reattaches.
// Single status read per ListsTable mount — NO polling, NO timers.
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { getUploadJobStatus } from '../api/endpoints';
import { clearPendingUploadJobId, getPendingUploadJobId } from '../lib/uploadSession';
import type { AnalysisProgressItem, UploadJobState } from '../types/results';
import { getLocale } from '../lib/i18n';
import '../styles/ResumeUploadBanner.css';

export type ResumeBucket = 'in_progress' | 'needs_review';

interface ResumeBannerState {
  bucket: ResumeBucket;
  done: number;
  total: number;
  /** Multi-row payload only: the running row, or the saving step (single-row/no-EF keeps the plain message). */
  row?: AnalysisProgressItem | null;
  saving?: boolean;
}

export function bucketForJobState(state: UploadJobState): ResumeBucket | null {
  switch (state) {
    case 'queued':
    case 'parsing':
    case 'awaiting_window':
    case 'analysing':
    case 'registering':
      return 'in_progress';
    case 'awaiting_commit':
      return 'needs_review';
    default:
      return null;
  }
}

const ResumeUploadBanner: React.FC = () => {
  const navigate = useNavigate();
  const { t } = useTranslation(['lists', 'alerts']);
  const [banner, setBanner] = useState<ResumeBannerState | null>(null);
  const mountedRef = useRef(true);
  const startedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;

    if (!startedRef.current) {
      startedRef.current = true;
      const jobId = getPendingUploadJobId();
      if (jobId) {
        void (async () => {
          try {
            const status = await getUploadJobStatus(jobId);
            const bucket = bucketForJobState(status.state);
            if (!bucket) {
              if (status.state === 'done' || status.state === 'error') {
                clearPendingUploadJobId();
              }
              if (mountedRef.current) setBanner(null);
              return;
            }
            if (mountedRef.current) {
              setBanner({
                bucket,
                done: status.records_processed ?? 0,
                total: status.records_total ?? 0,
                ...(status.analysis_progress && status.analysis_progress.length > 1
                  ? {
                      row: status.analysis_progress.find((r) => r.state === 'running') ?? null,
                      saving: status.progress_step === 'saving',
                    }
                  : {}),
              });
            }
          } catch (err) {
            if (err instanceof ApiError && err.status === 404) {
              clearPendingUploadJobId();
            }
            if (mountedRef.current) setBanner(null);
          }
        })();
      }
    }

    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!banner) return null;

  const fmtCount = (n: number) => n.toLocaleString(getLocale());
  const isReview = banner.bucket === 'needs_review';
  const message = isReview
    ? t('resumeBanner.needsReview')
    : banner.saving
      ? t('resumeBanner.inProgressSaving')
      : banner.row
        ? t('resumeBanner.inProgressRow', {
            label: banner.row.label_keys.map((k) => t(`alerts:${k}`)).join(' + '),
            done: fmtCount(banner.row.done),
            total: fmtCount(banner.row.total),
          })
        : banner.total > 0
          ? t('resumeBanner.inProgress', { done: fmtCount(banner.done), total: fmtCount(banner.total) })
          : t('resumeBanner.inProgressNoCounts');

  return (
    <div className="resume-upload-banner" role="status" data-job-bucket={banner.bucket}>
      <span className="resume-upload-banner-text">{message}</span>
      <button
        type="button"
        className="resume-upload-banner-action"
        onClick={() => navigate('/lists/new')}
      >
        {isReview ? t('resumeBanner.review') : t('resumeBanner.resume')}
      </button>
    </div>
  );
};

export default ResumeUploadBanner;
