// SPDX-License-Identifier: Apache-2.0

// The words for one Check credentials answer (AWS STS), shared by the dataset-source cards and the AWS card so
// the two surfaces of the ONE shared S3 credential say the same thing for the same outcome.

import type { TFunction } from 'i18next';

import type { S3CredentialCheckResult } from '../types/results';

export const s3CheckMessage = (t: TFunction, result: S3CredentialCheckResult): string =>
  result.valid
    ? t('settings.credentialsOk', {
        hint: result.access_key_hint || '—',
        principal: result.principal || '—',
        last4: result.account_last4 || '—',
      })
    : t(`settings.credentialsFailed.${result.outcome}`, { code: result.aws_error_code || '' });
