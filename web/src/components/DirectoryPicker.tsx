// SPDX-License-Identifier: Apache-2.0
//
// The rooted directory picker. The text field is the primary control (always editable); Browse is the
// convenience: it lists the approved download roots, then the child directories of the chosen folder
// (never files, never anything outside a root; the server refuses those by name). Keyboard: every entry
// is a real button; Up climbs to the parent until a root; "Use this folder" writes the current folder
// into the field.

import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getFsList } from '../api/endpoints';
import type { FsListResponse } from '../types/results';

type Props = {
  value: string;
  onChange: (path: string) => void;
  label: string;
  helper?: string;
  testId: string;
  disabled?: boolean;
  /** A read location may be typed outside the approved roots (a labelled power-user option); the
   *  field says so. Downloads still land only under a root. */
  annotateOutsideRoots?: boolean;
  /** "read": a folder the app only reads, so Browse also lists the read-only browse roots; "download"
   *  (default): a download destination, the download roots only */
  scope?: 'download' | 'read';
  /** Where Browse opens (e.g. the parent of the folder in use); the roots when the server will not list it */
  startDir?: string;
};

/** One comparable form for a path: `\` and `/` alike, no trailing separator, and a Windows drive path
 *  (`D:\...`) case-insensitive (a documented `D:\datasets\...` root must not read as outside itself). */
const normalizePath = (path: string): string => {
  const p = path.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[A-Za-z]:(\/|$)/.test(p) ? p.toLowerCase() : p;
};
/** A drive path as the server reads it (`d:/x` -> `<mount root>/d/x`, the mount root the server reports);
 *  the server does the real translation */
const asMounted = (normalized: string, mountRoot: string | null): string =>
  mountRoot && /^[a-z]:(\/|$)/.test(normalized) ? `${normalizePath(mountRoot)}/${normalized[0]}${normalized.slice(2)}` : normalized;
const underRoot = (path: string, roots: string[], mountRoot: string | null = null): boolean => {
  const p = normalizePath(path);
  const forms = [p, asMounted(p, mountRoot)];
  return roots.some((r) => {
    const root = normalizePath(r);
    return forms.some((f) => f === root || f.startsWith(`${root}/`));
  });
};

/** The folder a path sits in ('' when it has none): where Browse opens for a folder already in use */
export const parentFolder = (path: string): string => {
  const p = path.trim().replace(/[\\/]+$/, '');
  const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  if (cut <= 0) return '';
  const parent = p.slice(0, cut);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
};

const DirectoryPicker: React.FC<Props> = ({ value, onChange, label, helper, testId, disabled, annotateOutsideRoots, scope = 'download', startDir }) => {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<FsListResponse | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // the approved roots (a local listing, no request to any bucket), read once for the power-user note
  const [roots, setRoots] = useState<string[] | null>(null);
  const [mountRoot, setMountRoot] = useState<string | null>(null);

  useEffect(() => {
    if (!annotateOutsideRoots) return;
    let cancelled = false;
    getFsList()
      .then((res) => {
        if (cancelled || !res || !Array.isArray(res.roots)) return;
        setRoots(res.roots);
        setMountRoot(res.drive_mount_root ?? null);
      })
      .catch(() => { /* the note stays off when the roots cannot be read */ });
    return () => { cancelled = true; };
  }, [annotateOutsideRoots]);

  const outsideRoots = Boolean(annotateOutsideRoots) && roots !== null && value.trim() !== '' && !underRoot(value, roots, mountRoot);

  const load = async (dir: string | null, fallbackToRoots = false) => {
    setLoading(true);
    setError('');
    try {
      const res = await getFsList(dir ?? undefined, scope);
      setListing(res);
    } catch (err: unknown) {
      if (fallbackToRoots && dir) {
        // the start folder is outside every root the server lists: open at the roots instead, no error
        setLoading(false);
        await load(null);
        return;
      }
      const code = err instanceof Error ? err.message : 'directory_unreadable';
      setError(t(`settings.downloadRefused.${code}`, { defaultValue: code }));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load(startDir ? startDir : null, true);
  }, [open]);

  const noRoots = listing !== null && listing.roots.length === 0;

  return (
    <div className="settings-dirpicker" data-testid={testId}>
      <label>
        {label}
        <input
          type="text"
          value={value}
          disabled={disabled}
          data-testid={`${testId}-input`}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      {helper ? <p className="settings-status">{helper}</p> : null}
      {outsideRoots ? (
        <p className="settings-status settings-power-user" data-testid={`${testId}-outside-roots`}>
          {t('settings.folderOutsideRoots')}
        </p>
      ) : null}
      <button
        type="button"
        className="settings-probe-button"
        disabled={disabled}
        aria-expanded={open}
        data-testid={`${testId}-browse`}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? t('settings.browseClose') : t('settings.browse')}
      </button>
      {open ? (
        <div className="settings-dirpicker-panel" role="group" aria-label={t('settings.browse')} data-testid={`${testId}-panel`}>
          {loading ? <p className="settings-status">…</p> : null}
          {error ? <p className="settings-error" role="alert">{error}</p> : null}
          {noRoots ? <p className="settings-status" data-testid={`${testId}-noroots`}>{t('settings.browseNoRoots')}</p> : null}
          {listing && !noRoots ? (
            <>
              <p className="settings-status" data-testid={`${testId}-current`}>
                {listing.dir ? listing.dir : t('settings.browseRoots')}
              </p>
              <div className="settings-dirpicker-actions">
                {listing.dir ? (
                  <>
                    <button type="button" data-testid={`${testId}-up`} onClick={() => void load(listing.parent)}>
                      {t('settings.browseUp')}
                    </button>
                    <button
                      type="button"
                      data-testid={`${testId}-use`}
                      onClick={() => {
                        onChange(listing.dir as string);
                        setOpen(false);
                      }}
                    >
                      {t('settings.browseUseThis')}
                    </button>
                  </>
                ) : null}
              </div>
              <ul className="settings-dirpicker-list">
                {listing.entries.map((entry) => (
                  <li key={entry.path}>
                    <button type="button" data-testid={`${testId}-entry`} onClick={() => void load(entry.path)}>
                      {entry.name}
                      {/* a browse root is listed for reading only */}
                      {!listing.dir && (listing.read_only_roots ?? []).includes(entry.path) ? ` (${t('settings.browseReadOnly')})` : null}
                    </button>
                  </li>
                ))}
                {listing.entries.length === 0 ? <li className="settings-status">{t('settings.browseEmpty')}</li> : null}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

export default DirectoryPicker;
