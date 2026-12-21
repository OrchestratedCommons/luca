// SPDX-License-Identifier: Apache-2.0
//
// The user guide inside the app (route /guide/:page, opened from the "?" menu). Each page comes from
// GET /api/help/guide/{page} in the UI language, or in English when that edition does not have the page (a note
// says so). `?lang=` shows another edition (the guide's own language links use it).

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getGuidePage, type GuidePage as GuidePageData } from '../api/help';
import { supportedLngs } from '../lib/i18n';
import { defaultResolveLink, HEADING_ID_PREFIX, type LinkTarget } from '../lib/markdown';
import { wantsGuideFocus } from './HelpMenu';
import MarkdownView from './MarkdownView';
import { ErrorPanel, Loading } from './StateViews';
import '../styles/HelpMenu.css';

const GUIDE_LINK = /^(?:\.\.\/)?(?:([a-z]{2})\/)?(README|\d\d-[a-z0-9-]+)\.md(?:#(.*))?$/;

/** Where a link inside a guide page goes: another guide page in the app (keeping its edition), or the default policy. */
export function guideLinkTarget(href: string, currentLang: string): LinkTarget {
  const match = GUIDE_LINK.exec(href);
  if (!match) return defaultResolveLink(href);
  const [, folderLang, page, hash] = match;
  // "es/README.md" names an edition; "../02-lists.md" from inside an edition is the English page.
  const lang = folderLang ?? (href.startsWith('../') ? 'en' : currentLang);
  let to = `/guide/${page}`;
  if (lang !== currentLang) {
    if (!supportedLngs.includes(lang)) return null;
    to += `?lang=${lang}`;
  }
  if (hash) to += `#${hash}`;
  return { kind: 'route', to };
}

const GuidePage: React.FC = () => {
  const { t, i18n } = useTranslation('help');
  const { page = 'README' } = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  const asked = params.get('lang');
  const lang = asked && supportedLngs.includes(asked) ? asked : (i18n.language || 'en');
  const [data, setData] = useState<GuidePageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const bodyRef = useRef<HTMLElement>(null);
  const focusedFor = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    setError(null);
    getGuidePage(page, lang)
      .then((d) => { if (live) setData(d); })
      .catch(() => { if (live) { setData(null); setError(t('guide.loadFailed')); } });
    return () => { live = false; };
  }, [page, lang, attempt, t]);

  useEffect(() => {
    if (!data) return;
    const hash = location.hash.slice(1);
    if (hash) {
      let id = hash;
      try { id = decodeURIComponent(hash); } catch { /* keep the raw hash */ }
      document.getElementById(HEADING_ID_PREFIX + id)?.scrollIntoView?.({ block: 'start' });
    } else {
      document.querySelector('.main-content')?.scrollTo?.({ top: 0 });
    }
  }, [data, location.hash]);

  // Opened from the "?" menu: the chosen menu item is gone, so focus goes to the page heading (else the article),
  // once per navigation. Other ways in (sidebar, links, address bar) keep the normal focus.
  const ready = !!data && data.page === page;
  useEffect(() => {
    if (!ready || !wantsGuideFocus(location.state) || focusedFor.current === location.key) return;
    focusedFor.current = location.key;
    const body = bodyRef.current;
    const target = body?.querySelector<HTMLElement>('h1, h2') ?? body;
    if (!target) return;
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus();
  }, [ready, location.state, location.key]);

  const resolveLink = useCallback((href: string) => guideLinkTarget(href, data?.lang ?? lang), [data?.lang, lang]);
  const query = asked && supportedLngs.includes(asked) ? `?lang=${asked}` : '';

  if (error) return <ErrorPanel error={error} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!data || data.page !== page) return <Loading />;

  return (
    <div className="guide-page" data-testid="guide-page" lang={data.lang}>
      <nav className="guide-nav" aria-label={t('guide.contents')}>
        <ul>
          {data.pages.map((p) => (
            <li key={p.page}>
              <Link
                to={`/guide/${p.page}${query}`}
                aria-current={p.page === page ? 'page' : undefined}
                className={p.page === page ? 'active' : undefined}
              >
                {p.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <article className="guide-body" ref={bodyRef} tabIndex={-1}>
        {data.fallback && <p className="guide-fallback-note" role="note">{t('guide.englishFallback')}</p>}
        <MarkdownView source={data.markdown} resolveLink={resolveLink} className="markdown-view" />
      </article>
    </div>
  );
};

export default GuidePage;
