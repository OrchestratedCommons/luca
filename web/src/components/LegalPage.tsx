// SPDX-License-Identifier: Apache-2.0
//
// One license or notice file that ships with the app (route /legal/:name, linked from About), read from
// GET /api/help/legal/{name}. The files are legal texts and are shown as written (English).

import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getLegalFile, type LegalFile } from '../api/help';
import MarkdownView from './MarkdownView';
import { ErrorPanel, Loading } from './StateViews';
import '../styles/HelpMenu.css';

const LegalPage: React.FC = () => {
  const { t } = useTranslation('help');
  const { name = '' } = useParams();
  const [file, setFile] = useState<LegalFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setError(null);
    getLegalFile(name)
      .then((f) => { if (live) setFile(f); })
      .catch(() => { if (live) { setFile(null); setError(t('legal.loadFailed')); } });
    return () => { live = false; };
  }, [name, attempt, t]);

  if (error) return <ErrorPanel error={error} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!file || file.name !== name) return <Loading />;

  return (
    <div className="legal-page" data-testid="legal-page" lang="en">
      {file.format === 'markdown'
        ? <MarkdownView source={file.content} />
        : <pre className="legal-text">{file.content}</pre>}
    </div>
  );
};

export default LegalPage;
