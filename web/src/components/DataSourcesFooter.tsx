// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DATA_EXPLORER_URL, getAttribution, type Attribution } from '../api/attribution';
import '../styles/DataSources.css';

/**
 * The app's one data attribution surface: a footer that opens the data sources, their licenses and the
 * citation every export carries (the same text as the CSV and PDF exports). The citation text comes from
 * the server and stays in its original language; the surrounding words are translated.
 */
export default function DataSourcesFooter() {
  const { t } = useTranslation('common');
  const [data, setData] = useState<Attribution | null>(null);
  const [failed, setFailed] = useState(false);

  const onToggle = (open: boolean) => {
    if (!open || data) return;
    setFailed(false);
    // The panel lists every dataset the app can read, so it asks for the block that includes the emissions
    // datasets the emission factors use (app/results/attribution.py ANALYSIS_DATASETS["detail_ef"]).
    getAttribution(undefined, 'detail_ef')
      .then(setData)
      .catch(() => setFailed(true));
  };

  return (
    <footer className="data-sources-footer" data-testid="data-sources-footer">
      <details onToggle={(e) => onToggle((e.currentTarget as HTMLDetailsElement).open)}>
        <summary>{t('dataSources.open')}</summary>
        <div className="data-sources-body">
          <p>{t('dataSources.independent')}</p>
          <p>
            {t('dataSources.source')}{' '}
            <a href={DATA_EXPLORER_URL} target="_blank" rel="noreferrer">{t('dataSources.explorer')}</a>
          </p>
          <p>{t('dataSources.intro')}</p>
          {failed ? <p role="alert">{t('dataSources.failed')}</p> : null}
          {!data && !failed ? <p>{t('dataSources.loading')}</p> : null}
          {data ? (
            <>
              <h2>{t('dataSources.citeHeading')}</h2>
              {data.entries[0] ? <p data-testid="data-sources-lead">{data.entries[0].text}</p> : null}
              {data.datasets.length ? (
                <ul data-testid="data-sources-datasets">
                  {data.datasets.map((dataset) => (
                    <li key={dataset.key} data-testid={`data-source-${dataset.key}`}>
                      <h3 className="data-source-name">{dataset.name} ({dataset.license})</h3>
                      {dataset.citations.length ? (
                        <ul>
                          {dataset.citations.map((citation) => <li key={citation}>{citation}</li>)}
                        </ul>
                      ) : null}
                      {dataset.components.length ? (
                        <ul>
                          {dataset.components.map((component) => (
                            <li key={component.key} data-testid={`data-source-component-${component.key}`}>
                              <h4 className="data-source-component">{component.name}</h4>
                              <ul>
                                {component.citations.map((citation) => <li key={citation}>{citation}</li>)}
                              </ul>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p>{data.method_note}</p>
              <p>
                <a href={data.terms_url} target="_blank" rel="noreferrer">{t('dataSources.terms')}</a>
              </p>
            </>
          ) : null}
        </div>
      </details>
    </footer>
  );
}
