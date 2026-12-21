// SPDX-License-Identifier: Apache-2.0

const PENDING_UPLOAD_JOB_ID_KEY = 'lucanalytics.pendingUploadJobId';

export function getPendingUploadJobId(): string | null {
  try {
    return localStorage.getItem(PENDING_UPLOAD_JOB_ID_KEY);
  } catch {
    return null;
  }
}

export function setPendingUploadJobId(jobId: string): void {
  try {
    localStorage.setItem(PENDING_UPLOAD_JOB_ID_KEY, jobId);
  } catch {
    /* no-op */
  }
}

export function clearPendingUploadJobId(): void {
  try {
    localStorage.removeItem(PENDING_UPLOAD_JOB_ID_KEY);
  } catch {
    /* no-op */
  }
}
