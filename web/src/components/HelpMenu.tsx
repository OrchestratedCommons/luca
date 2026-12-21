// SPDX-License-Identifier: Apache-2.0
//
// The "?" menu of the top bar: About, User guide, Downloads. A menu button (aria-haspopup="menu"): Enter, Space or
// Arrow Down opens it on the first item, Arrow Up on the last; Arrow keys, Home and End move; Esc closes and returns
// focus to the button; Tab or a click outside closes it.

import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AboutDialog, DownloadsDialog } from './HelpDialogs';
import '../styles/HelpMenu.css';

type Dialog = 'about' | 'downloads' | null;

/** Router state of the "User guide" item: the guide page moves focus to its heading (the menu item is gone). */
export const GUIDE_FOCUS_STATE = { focusGuide: true } as const;

export function wantsGuideFocus(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as { focusGuide?: unknown }).focusGuide === true;
}

const HelpMenu: React.FC = () => {
  const { t } = useTranslation('help');
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef<'first' | 'last'>('first');

  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  const focusItem = (index: number) => {
    const list = items();
    if (list.length) list[(index + list.length) % list.length].focus();
  };

  useEffect(() => {
    if (!open) return;
    const list = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (list?.length) list[focusOnOpen.current === 'first' ? 0 : list.length - 1].focus();
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const openMenu = (where: 'first' | 'last') => {
    focusOnOpen.current = where;
    setOpen(true);
  };
  const closeMenu = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  const onButtonKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      openMenu(e.key === 'ArrowDown' ? 'first' : 'last');
    }
  };

  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLElement);
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusItem(index + 1); break;
      case 'ArrowUp': e.preventDefault(); focusItem(index - 1); break;
      case 'Home': e.preventDefault(); focusItem(0); break;
      case 'End': e.preventDefault(); focusItem(-1); break;
      case 'Escape': e.preventDefault(); e.stopPropagation(); closeMenu(); break;
      case 'Tab': setOpen(false); break;
      default: break;
    }
  };

  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };
  const closeDialog = () => {
    setDialog(null);
    buttonRef.current?.focus();
  };

  return (
    <div className="help-menu">
      <button
        ref={buttonRef}
        type="button"
        className="help-menu-button"
        aria-label={t('menu.buttonLabel')}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? 'help-menu-list' : undefined}
        data-testid="help-menu-button"
        onClick={() => (open ? setOpen(false) : openMenu('first'))}
        onKeyDown={onButtonKeyDown}
      >
        ?
      </button>
      {open && (
        <div
          ref={menuRef}
          id="help-menu-list"
          className="help-menu-list"
          role="menu"
          aria-label={t('menu.ariaLabel')}
          onKeyDown={onMenuKeyDown}
        >
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => choose(() => setDialog('about'))}>
            {t('menu.about')}
          </button>
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => choose(() => navigate('/guide', { state: GUIDE_FOCUS_STATE }))}>
            {t('menu.guide')}
          </button>
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => choose(() => setDialog('downloads'))}>
            {t('menu.downloads')}
          </button>
        </div>
      )}
      {dialog === 'about' && <AboutDialog onClose={closeDialog} />}
      {dialog === 'downloads' && <DownloadsDialog onClose={closeDialog} />}
    </div>
  );
};

export default HelpMenu;
