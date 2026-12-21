// SPDX-License-Identifier: Apache-2.0

import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Navigate, Routes, Route, useLocation } from 'react-router-dom';
import AppShell from './components/AppShell';
import ListsTable from './components/ListsTable';
import { Loading } from './components/StateViews';
import DataSourcesFooter from './components/DataSourcesFooter';
import { ErrorBoundary, NotFoundPage, PageErrorFallback } from './components/ErrorBoundary';
import { getMeta } from './api/endpoints';
import { setLossYears, getLossYears } from './lib/lossConfig';
import { MetaProvider } from './lib/meta';

// The landing page loads with the app; the other pages (the results page carries the maps and the PDF
// report) load when first opened.
const ResultsShell = lazy(() => import('./components/ResultsShell'));
const NewListShell = lazy(() => import('./components/NewListShell'));
const Settings = lazy(() => import('./components/Settings'));
const GuidePage = lazy(() => import('./components/GuidePage'));
const LegalPage = lazy(() => import('./components/LegalPage'));

function App() {
  const [metaReady, setMetaReady] = useState(getLossYears().length > 0);
  const location = useLocation();
  const resetHandledRef = useRef(false);

  // A saved or reloaded link opens its own page. The one exception is the New list page: an upload in progress
  // lives in that page's memory, so a reload there goes to the Lists page, whose banner resumes the upload.
  const shouldResetToLists = !resetHandledRef.current && location.pathname === '/lists/new';
  if (!resetHandledRef.current) {
    resetHandledRef.current = true;
  }

  useEffect(() => {
    if (metaReady) return;
    getMeta()
      .then(m => { setLossYears(m.loss_years); })
      .catch(() => { /* leave empty; components show empty year UI, tables still render totals */ })
      .finally(() => setMetaReady(true));
  }, [metaReady]);

  if (shouldResetToLists) return <Navigate to="/" replace />;
  if (!metaReady) return null;

  return (
    <MetaProvider>
      <AppShell>
        <ErrorBoundary resetKey={location.pathname} fallback={(reset) => <PageErrorFallback onRetry={reset} />}>
          <Suspense fallback={<Loading />}>
            <Routes>
              <Route path="/" element={<ListsTable />} />
              <Route path="/lists/new" element={<NewListShell />} />
              <Route path="/lists/:listId" element={<ResultsShell />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/guide" element={<GuidePage />} />
              <Route path="/guide/:page" element={<GuidePage />} />
              <Route path="/legal/:name" element={<LegalPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
        <DataSourcesFooter />
      </AppShell>
    </MetaProvider>
  );
}

export default App;
