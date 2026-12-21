// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import i18n from '../lib/i18n';
import { ApiError } from '../api/client';
import {
  getLists,
  renameList,
  deleteList,
  getExportUrl,
  downloadCsv,
  exportErrorMessage,
} from '../api/endpoints';
import { ListMeta } from '../types/results';
import { Loading, EmptyState, ErrorPanel } from './StateViews';
import { filterLists, sortLists, ListSortKey, SortDir } from '../lib/listsSort';
import { listCsvFilename } from '../lib/exportFilename';
import { analysisTagLabel } from '../lib/driverDisplay';
import { getLocale } from '../lib/i18n';
import { isListIncomplete, listCompletenessDisplay } from '../lib/completeness';
import ResumeUploadBanner from './ResumeUploadBanner';
import RerunDialog from './RerunDialog';
import ImportYieldsDialog from './ImportYieldsDialog';
import RowMenu from './RowMenu';
import '../styles/ListsTable.css';

const ListsTable: React.FC = () => {
  const navigate = useNavigate();
  const { t } = useTranslation('lists');
  const [lists, setLists] = useState<ListMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<ListSortKey>('created_at');
  const [sortDir, setSortDir] = useState<SortDir>('desc');   // matches API default order
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  // The "..." the open menu is anchored to. One menu is open at a time, so one ref holds it; the
  // menu itself is portaled to <body> by RowMenu, so the table's overflow can never clip it.
  const menuAnchorRef = useRef<HTMLButtonElement | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [rerunList, setRerunList] = useState<ListMeta | null>(null);
  // "Add emissions factors" opens the same dialog in its add-an-analysis form; "Import yields" opens its own.
  const [addEfList, setAddEfList] = useState<ListMeta | null>(null);
  const [importList, setImportList] = useState<ListMeta | null>(null);

  // Blur + Enter both fire on a commit; guard against the double-commit race that issues two
  // PATCH requests (and can briefly leave the list row flashing a stale value). Reset on each new
  // rename-start so the next commit is allowed.
  const committingRef = useRef(false);

  useEffect(() => {
    const fetchLists = async () => {
      try {
        setLoading(true);
        const data = await getLists();
        setLists(data);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : i18n.t('table.loadFailed', { ns: 'lists' }));
      } finally {
        setLoading(false);
      }
    };

    fetchLists();
  }, []);

  // Notice/toast timeout
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Click outside listener to dismiss ellipsis menus
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.row-menu') && !target.closest('.ellipsis-btn')) {
        setOpenMenuId(null);
      }
    };
    document.addEventListener('click', handleOutsideClick);
    return () => document.removeEventListener('click', handleOutsideClick);
  }, []);

  const onSort = (key: ListSortKey) => {
    if (key === sortKey) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const glyph = (key: ListSortKey) => key === sortKey ? (sortDir === 'asc' ? ' 🔼' : ' 🔽') : '';

  const startRename = (l: ListMeta) => {
    setEditingId(l.list_id);
    setEditValue(l.name);
    setOpenMenuId(null);
    committingRef.current = false;   // arm the guard for the next commit
  };

  const commitRename = async (l: ListMeta) => {
    if (committingRef.current) return;   // blur + Enter double-fire guard
    const name = editValue.trim();
    setEditingId(null);
    if (!name || name === l.name) return; // empty or unchanged name: nothing to do
    committingRef.current = true;
    try {
      await renameList(l.list_id, name);
      // Apply the rename to the row we already have; never replace it with the response. The response
      // carries the server's derived fields, but the row we hold already has them, so a rename can
      // never blank the newer-data chip, the dates or the S3 figures.
      setLists(prev => prev.map(x => x.list_id === l.list_id ? { ...x, name } : x));
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : t('table.renameFailed'));
    } finally {
      committingRef.current = false;
    }
  };

  const onDelete = async (l: ListMeta) => {
    setOpenMenuId(null);
    if (!window.confirm(t('table.deleteConfirm', { name: l.name }))) return;
    const prev = lists;
    setLists(prev.filter(x => x.list_id !== l.list_id));       // optimistic
    try {
      await deleteList(l.list_id);
    } catch {
      setLists(prev);
      setNotice(t('table.deleteFailed'));
    }      // rollback
  };

  const onExport = (l: ListMeta) => {
    setOpenMenuId(null);
    void downloadCsv(getExportUrl(l.list_id, 'post2020'), listCsvFilename(l.name, l.list_id, 'post2020'))
      .catch((err) => setNotice(exportErrorMessage(err, t)));
  };

  // Latest processed year: no year is sent, the server serves the newest one.
  const onExportEf = (l: ListMeta) => {
    setOpenMenuId(null);
    void downloadCsv(getExportUrl(l.list_id, 'ef'), listCsvFilename(l.name, l.list_id, 'ef'))
      .catch((err) => setNotice(exportErrorMessage(err, t)));
  };

  const visible = useMemo(
    () => sortLists(filterLists(lists, query), sortKey, sortDir),
    [lists, query, sortKey, sortDir]
  );

  return (
    <div className="lists-table-container">
      <ResumeUploadBanner />

      {loading ? (
        <Loading />
      ) : error ? (
        <ErrorPanel error={error} onRetry={() => window.location.reload()} />
      ) : (
        <>
          <div className="lists-header-block">
            <h1>{t('table.title')}</h1>
            <button className="new-list-cta" onClick={() => navigate('/lists/new')}>
              {t('table.newList')}
            </button>
          </div>

          <div className="lists-search-container">
            <input
              className="lists-search"
              placeholder={t('table.searchPlaceholder')}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>

          {notice && (
            <div className="lists-notice" role="status">
              {notice}
            </div>
          )}

          {lists.length === 0 ? (
            <EmptyState message={t('table.noLists')} />
          ) : (
            <table className="lists-table">
              <thead>
                <tr>
                  <th className="sortable" onClick={() => onSort('name')} aria-sort={sortKey === 'name' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="header-sort-button" onClick={(e) => { e.stopPropagation(); onSort('name'); }}>
                      {t('table.colName')}{glyph('name')}
                    </button>
                  </th>
                  <th className="sortable" onClick={() => onSort('location_count')} aria-sort={sortKey === 'location_count' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="header-sort-button" onClick={(e) => { e.stopPropagation(); onSort('location_count'); }}>
                      {t('table.colLocations')}{glyph('location_count')}
                    </button>
                  </th>
                  <th className="sortable" onClick={() => onSort('commodity')} aria-sort={sortKey === 'commodity' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="header-sort-button" onClick={(e) => { e.stopPropagation(); onSort('commodity'); }}>
                      {t('table.colCommodity')}{glyph('commodity')}
                    </button>
                  </th>
                  <th>{t('table.colAnalyses')}</th>
                  <th className="sortable" onClick={() => onSort('last_run')} aria-sort={sortKey === 'last_run' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="header-sort-button" onClick={(e) => { e.stopPropagation(); onSort('last_run'); }}>
                      {t('table.colLastProcessed')}{glyph('last_run')}
                    </button>
                  </th>
                  <th className="sortable" onClick={() => onSort('created_at')} aria-sort={sortKey === 'created_at' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="header-sort-button" onClick={(e) => { e.stopPropagation(); onSort('created_at'); }}>
                      {t('table.colCreated')}{glyph('created_at')}
                    </button>
                  </th>
                  <th>{t('table.colActions')}</th>
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="no-matches-row">
                      {t('table.noMatches', { query })}
                    </td>
                  </tr>
                ) : (
                  visible.map(list => {
                    const d = listCompletenessDisplay(list);
                    return (
                    <tr key={list.list_id}>
                      <td className="list-name-cell">
                        {editingId === list.list_id ? (
                          <input
                            className="list-name-input"
                            value={editValue}
                            onChange={e => setEditValue(e.target.value)}
                            onBlur={() => commitRename(list)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') commitRename(list);
                              else if (e.key === 'Escape') setEditingId(null);
                            }}
                            maxLength={200}
                            autoFocus
                          />
                        ) : (
                          <>
                            <Link to={`/lists/${list.list_id}`} className="list-link">
                              {list.name}
                            </Link>
                            {d.incomplete && (
                              <span
                                className="list-incomplete-marker"
                                data-testid={`list-incomplete-marker-${list.list_id}`}
                                role="img"
                                aria-label={
                                  'percent' in d
                                    ? t('completeness.markerAria', {
                                        ns: 'common',
                                        computed: d.computed,
                                        total: d.total,
                                      })
                                    : t('completeness.markerAriaUnknown', { ns: 'common' })
                                }
                                title={
                                  'percent' in d
                                    ? t('completeness.note', {
                                        ns: 'common',
                                        computed: d.computed,
                                        total: d.total,
                                        percent: d.percent,
                                      })
                                    : t('completeness.noteUnknown', { ns: 'common' })
                                }
                              >
                                {t('completeness.markerLabel', { ns: 'common' })}
                              </span>
                            )}
                          </>
                        )}
                      </td>
                      <td>{list.location_count}</td>
                      <td>{list.commodity || '—'}</td>
                      <td>
                        <div className="analyses-badges">
                          {list.analyses.map(analysis => (
                            <span key={analysis} className="analysis-badge">
                              {analysisTagLabel(t, analysis)}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td>
                        {list.last_run ? new Date(list.last_run).toLocaleDateString(getLocale()) : '—'}
                        {/* At most one update/newer-data status chip in the Last Processed cell: an
                            in-flight update wins over newer data. No update/newer-data status renders in the Name
                            cell; the completeness marker (list-incomplete-marker) lives there. */}
                        {list.update_in_progress ? (
                          <span
                            className="list-updating-marker"
                            data-testid={`list-updating-${list.list_id}`}
                            role="status"
                            title={t('table.updatingTitle')}
                          >
                            {t('table.updating')}
                          </span>
                        ) : list.newer_data_available ? (
                          <span
                            className="list-newer-data-marker"
                            data-testid={`list-newer-data-${list.list_id}`}
                            title={t('table.newerDataTitle')}
                          >
                            {t('table.newerData')}
                          </span>
                        ) : null}
                      </td>
                      <td>{list.created_at ? new Date(list.created_at).toLocaleDateString(getLocale()) : '—'}</td>
                      <td className="lists-row-actions">
                        <button
                          className="ellipsis-btn"
                          aria-haspopup="menu"
                          aria-expanded={openMenuId === list.list_id}
                          onClick={(e) => {
                            menuAnchorRef.current = e.currentTarget;
                            setOpenMenuId(id => id === list.list_id ? null : list.list_id);
                          }}
                        >
                          ⋯
                        </button>
                        {openMenuId === list.list_id && (
                          <RowMenu anchor={menuAnchorRef.current} onClose={() => setOpenMenuId(null)}>
                            <button role="menuitem" onClick={() => startRename(list)}>{t('table.menuRename')}</button>
                            <button role="menuitem" onClick={() => onDelete(list)}>{t('table.menuDelete')}</button>
                            <button
                              role="menuitem"
                              disabled={isListIncomplete(list)}
                              title={isListIncomplete(list) ? t('completeness.exportListIncomplete', { ns: 'common' }) : undefined}
                              onClick={() => onExport(list)}
                            >
                              {t('table.menuExport')}
                            </button>
                            {list.analyses.includes('ef') && (
                              <button
                                role="menuitem"
                                disabled={isListIncomplete(list)}
                                title={isListIncomplete(list) ? t('completeness.exportListIncomplete', { ns: 'common' }) : undefined}
                                onClick={() => onExportEf(list)}
                              >
                                {t('table.menuExportEf')}
                              </button>
                            )}
                            <button role="menuitem" onClick={() => { setOpenMenuId(null); setRerunList(list); }}>
                              {t('table.menuRunAgain')}
                            </button>
                            {!list.analyses.includes('ef') && (
                              <button
                                role="menuitem"
                                disabled={isListIncomplete(list)}
                                title={isListIncomplete(list) ? t('completeness.exportListIncomplete', { ns: 'common' }) : undefined}
                                onClick={() => { setOpenMenuId(null); setAddEfList(list); }}
                              >
                                {t('table.menuAddEf')}
                              </button>
                            )}
                            {list.analyses.includes('ef') && (
                              <button role="menuitem" onClick={() => { setOpenMenuId(null); setImportList(list); }}>
                                {t('table.menuImportYields')}
                              </button>
                            )}
                          </RowMenu>
                        )}
                      </td>
                    </tr>
                  );
                  })
                )}
              </tbody>
            </table>
          )}
        </>
      )}
      {addEfList && (
        <RerunDialog
          listId={addEfList.list_id}
          listName={addEfList.name}
          addAnalyses={['ef']}
          onClose={() => setAddEfList(null)}
        />
      )}
      {importList && (
        <ImportYieldsDialog
          listId={importList.list_id}
          listName={importList.name}
          onClose={() => setImportList(null)}
        />
      )}
      {rerunList && (
        <RerunDialog
          listId={rerunList.list_id}
          listName={rerunList.name}
          onClose={() => setRerunList(null)}
        />
      )}
    </div>
  );
};

export default ListsTable;
