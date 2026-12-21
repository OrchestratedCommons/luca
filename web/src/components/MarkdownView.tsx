// SPDX-License-Identifier: Apache-2.0
//
// Shows a Markdown page the app ships (lib/markdown.ts makes the HTML safe). An in-app link opens its route without a
// page reload; an in-page link scrolls to its heading.

import React, { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { renderMarkdown, type LinkTarget } from '../lib/markdown';

type Props = {
  source: string;
  resolveLink?: (href: string) => LinkTarget;
  className?: string;
};

const MarkdownView: React.FC<Props> = ({ source, resolveLink, className }) => {
  const navigate = useNavigate();
  const html = useMemo(() => renderMarkdown(source, resolveLink), [source, resolveLink]);

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest('a');
    if (!anchor || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const route = anchor.getAttribute('data-route');
    if (route) {
      e.preventDefault();
      navigate(route);
      return;
    }
    const id = anchor.getAttribute('data-anchor');
    if (id) {
      e.preventDefault();
      document.getElementById(id)?.scrollIntoView?.({ block: 'start' });
    }
  };

  return (
    // The links inside are real <a> elements (keyboard-operable: Enter fires click); the handler only routes them.
    <div className={className ?? 'markdown-view'} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
  );
};

export default MarkdownView;
