// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ColumnDef,
  ExpandedState,
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  getPaginationRowModel,
  PaginationState,
  SortingState,
  useReactTable,
} from '@tanstack/react-table';
import type { RowData } from '@tanstack/react-table';
import '../styles/DataTable.css';

declare module '@tanstack/react-table' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    numeric?: boolean;
    /** The trailing DETAILS/MAP column — its cells hide at narrow widths (DataTable.css), where the pair
     *  renders stacked inside the row's first cell instead (RowActions placement="narrow"). */
    actions?: boolean;
    /** The leading Order column (number + DETAILS + MAP) is PINNED to the left edge of the scroll
     *  container on both tabs — header, aggregate and data cells sticky-left with an opaque background
     *  (DataTable.css `*--pinned`), so it stays in view while the rest of the table scrolls horizontally. */
    pinned?: boolean;
    /** The column's name for its keyboard sort button when the header renders more than text (an info chip,
     *  a toggle). A plain-text header is its own label. */
    sortLabel?: string;
  }
}

interface DataTableProps<T extends object> {
  data: T[];
  columns: ColumnDef<T>[];
  aggregateRow?: T | null;
  onRowClick?: (row: T) => void;
  enablePagination?: boolean;
  selectedRowId?: number | null;
  initialSorting?: SortingState;
  /** The rows-per-page choices. Present ⇒ a labelled "Rows per page" <select> joins the pager. */
  pageSizeOptions?: number[];
  /** Controlled page size. Absent ⇒ the historical fixed 50. A change returns to page 1. */
  pageSize?: number;
  onPageSizeChange?: (size: number) => void;
  /** The range line ("Showing 1–8 of 8 errors · 278 total"). `count` is rows AFTER filtering and
   *  BEFORE pagination; it is announced politely, so a filter change is not silent to a screen reader. */
  rangeLabel?: (from: number, to: number, count: number) => ReactNode;
}

const SORT_GLYPH: Record<string, string> = { asc: ' 🔼', desc: ' 🔽' };
const sortGlyph = (sorted: false | 'asc' | 'desc') => (sorted ? SORT_GLYPH[sorted] : null);
/** The header button sorts once: the cell's own click handler (the mouse path) must not run again. */
const sortClick = (toggle: ((e: unknown) => void) | undefined) => (e: MouseEvent) => {
  e.stopPropagation();
  toggle?.(e);
};

const DataTable = <T extends object>({ 
  data, 
  columns, 
  aggregateRow,
  onRowClick,
  enablePagination = false,
  selectedRowId = null,
  initialSorting,
  pageSizeOptions,
  pageSize,
  onPageSizeChange,
  rangeLabel,
}: DataTableProps<T>) => {
  const { t } = useTranslation('common');
  const [sorting, setSorting] = useState<SortingState>(initialSorting ?? []);
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: pageSize ?? 50,
  });
  // The "Go to page" box: a draft string the user types; it is cleared on a submit that moves the page.
  const [pageJump, setPageJump] = useState('');

  // A parent-owned page size (the review screen persists it) wins over the local pager state; a change
  // returns to page 1 because the row that was on screen is no longer the same slice.
  useEffect(() => {
    if (pageSize === undefined) return;
    setPagination((p) => (p.pageSize === pageSize ? p : { pageIndex: 0, pageSize }));
  }, [pageSize]);

  // The controlled pagination state means TanStack's autoResetPageIndex cannot move the page on its
  // own, so a new data array (a filter, a search, a poll) returns to page 1 here. This is the
  // documented autoResetPageIndex behaviour, kept for every DataTable consumer (PostTab included).
  useEffect(() => {
    setPagination((p) => (p.pageIndex === 0 ? p : { ...p, pageIndex: 0 }));
  }, [data]);

  // A new sort reorders the WHOLE row set, so the row that was on screen is no longer the same slice:
  // a sort change returns to page 1, exactly as a filter/search change does (same autoResetPageIndex rule).
  useEffect(() => {
    setPagination((p) => (p.pageIndex === 0 ? p : { ...p, pageIndex: 0 }));
  }, [sorting]);

  const table = useReactTable({
    data,
    columns,
    state: {
      sorting,
      expanded,
      pagination,
    },
    onSortingChange: setSorting,
    onExpandedChange: setExpanded,
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getPaginationRowModel: enablePagination ? getPaginationRowModel() : undefined,
    enableSortingRemoval: true,
    enableMultiSort: false,
  });

  const pageCount = table.getPageCount();

  // A typed page number is an INDEX the user means, so it is clamped into 1..pageCount rather than ignored:
  // 99 on a 6-page table lands on the last page, 0 on the first. An empty or non-integer draft does nothing.
  const submitPageJump = (e: FormEvent) => {
    e.preventDefault();
    const draft = pageJump.trim();
    if (draft === '') return;
    const n = Number(draft);
    if (!Number.isInteger(n)) return;
    table.setPageIndex(Math.min(Math.max(n, 1), Math.max(pageCount, 1)) - 1);
    setPageJump('');
  };

  const filteredRowCount = table.getPrePaginationRowModel().rows.length;
  const rangeFrom = filteredRowCount === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const rangeTo = Math.min((pagination.pageIndex + 1) * pagination.pageSize, filteredRowCount);

  return (
    <div className="data-table-wrapper">
    <div className="data-table-container">
      <table className="data-table">
        <thead>
          {table.getHeaderGroups().map(headerGroup => (
            <tr key={headerGroup.id}>
              {headerGroup.headers.map(header => (
                <th 
                  key={header.id} 
                  colSpan={header.colSpan}
                  className={`header-cell${header.column.getCanSort() ? ' sortable' : ''}${header.column.columnDef.meta?.numeric ? ' header-cell--numeric' : ''}${header.column.columnDef.meta?.actions ? ' header-cell--actions' : ''}${header.column.columnDef.meta?.pinned ? ' header-cell--pinned' : ''}`}
                  onClick={header.column.getToggleSortingHandler()}
                  aria-sort={
                    header.column.getCanSort()
                      ? (header.column.getIsSorted() === 'asc'
                        ? 'ascending'
                        : header.column.getIsSorted() === 'desc'
                          ? 'descending'
                          : 'none')
                      : undefined
                  }
                >
                  {header.isPlaceholder ? null : (
                    <div className="header-content">
                      {/* A sortable header is a button for the keyboard (the cell's click stays for the mouse). A
                          plain-text header IS the button; a header with its own controls (an info chip, a toggle)
                          keeps them and gets a sort button that is visible while it has focus. */}
                      {header.column.getCanSort() && typeof header.column.columnDef.header === 'string' ? (
                        <button type="button" className="header-sort-button" onClick={sortClick(header.column.getToggleSortingHandler())}>
                          {header.column.columnDef.header}
                          {sortGlyph(header.column.getIsSorted())}
                        </button>
                      ) : (
                        <>
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {sortGlyph(header.column.getIsSorted())}
                          {header.column.getCanSort() && (
                            <button type="button" className="header-sort-button header-sort-button--focus-only" onClick={sortClick(header.column.getToggleSortingHandler())}>
                              {t('table.sortBy', { column: header.column.columnDef.meta?.sortLabel ?? header.column.id })}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {/* Sticky aggregate row. position: sticky on <tr> is ignored by browsers;
              sticky lives on .aggregate-cell (see DataTable.css). The top offset equals
              the header-stack height, which differs by tab (Post = 1 row, Alerts = 2 rows
              with the grouped header). HEADER_ROW_REM must match the nth-child top in CSS. */}
          {(() => {
            const headerRowCount = table.getHeaderGroups().length;   // 1 Post, 2 Alerts
            const HEADER_ROW_REM = 2.7;  // COUPLING: must match .header-cell nth-child top in DataTable.css
            const aggTop = `${headerRowCount * HEADER_ROW_REM}rem`;
            return (
          <>
          {aggregateRow && (
            <tr className="aggregate-row" style={{ ['--agg-top' as any]: aggTop }}>
              {/* Aggregate-row invariant: exactly one <td> per
                  visible leaf column, in the same order and from the same column set
                  that data rows use, applying each column's own cell renderer. No column
                  skipped, duplicated, reordered, or invented.
                  getAllLeafColumns() is the canonical leaves-only column set
                  (getLeafHeaders() includes group PARENT headers → stray 7th cell). */}
              {table.getAllLeafColumns().filter(col => col.getIsVisible()).map(col => {
                let cellValue: React.ReactNode;
                if (col.id === 'actions') {
                  cellValue = null;                       // the aggregate row carries no row actions
                } else if (col.id === 'name') {
                  cellValue = t('table.allLocations');
                } else if (typeof col.columnDef.cell === 'function') {
                  try {
                    cellValue = (col.columnDef.cell as Function)({
                      getValue: () => (aggregateRow as any)[col.id],
                      row: { original: aggregateRow },
                      column: col,
                      table: table,
                      getContext: () => ({
                        table: table,
                        column: col,
                        row: { original: aggregateRow },
                      }),
                    });
                  } catch {
                    // If the cell function fails (e.g. it reaches into row.original
                    // shape it doesn't expect), fall back to the raw aggregate value.
                    cellValue = (aggregateRow as any)[col.id];
                  }
                } else {
                  cellValue = (aggregateRow as any)[col.id];
                }
                return (
                  <td key={`aggregate-${col.id}`}
                      className={`aggregate-cell${col.columnDef.meta?.numeric ? ' cell-numeric' : ''}${col.columnDef.meta?.pinned ? ' aggregate-cell--pinned' : ''}`}>
                    {cellValue}
                  </td>
                );
              })}
            </tr>
          )}
          </>
            );
          })()}
          {table.getRowModel().rows.map(row => (
            <tr 
              key={row.id} 
              className={`data-row ${'status' in row.original && row.original.status === 'error' ? 'error-row' : ''} ${onRowClick ? 'clickable' : ''} ${'location_id' in row.original && (row.original as any).location_id === selectedRowId && selectedRowId != null ? 'selected' : ''}`}
              onClick={() => onRowClick?.(row.original)}
            >
              {row.getVisibleCells().map(cell => (
                <td key={cell.id} className={`data-cell${cell.column.columnDef.meta?.numeric ? ' cell-numeric' : ''}${cell.column.columnDef.meta?.actions ? ' data-cell--actions' : ''}${cell.column.columnDef.meta?.pinned ? ' data-cell--pinned' : ''}`}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>

      {enablePagination && (
        <div className="pagination-controls">
          {rangeLabel && (
            <span className="pagination-range" role="status" aria-live="polite">
              {rangeLabel(rangeFrom, rangeTo, filteredRowCount)}
            </span>
          )}
          {pageSizeOptions && pageSizeOptions.length > 0 && (
            <label className="pagination-page-size">
              <span>{t('table.rowsPerPage')}</span>
              <select
                aria-label={t('table.rowsPerPage')}
                value={pagination.pageSize}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setPagination({ pageIndex: 0, pageSize: next });
                  onPageSizeChange?.(next);
                }}
              >
                {pageSizeOptions.map((size) => (
                  <option key={size} value={size}>{size}</option>
                ))}
              </select>
            </label>
          )}
          <button
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
            className="pagination-btn"
          >
            {t('actions.previous')}
          </button>
          <span className="pagination-info">
            {t('table.pageOfPages', {
              x: table.getState().pagination.pageIndex + 1,
              y: pageCount || 1,
            })}
          </span>
          {/* "Go to page": a typed page number, shown only when there is more than one page. noValidate because
              min/max describe the range but must NOT veto the submit — an out-of-range number is CLAMPED by
              submitPageJump (99 on 6 pages goes to page 6), which native constraint validation would block. */}
          {pageCount > 1 && (
            <form className="pagination-goto" onSubmit={submitPageJump} noValidate>
              <label className="pagination-goto-label">
                <span>{t('table.goToPage')}</span>
                <input
                  type="number"
                  min={1}
                  max={pageCount}
                  inputMode="numeric"
                  aria-label={t('table.goToPage')}
                  value={pageJump}
                  onChange={(e) => setPageJump(e.target.value)}
                />
              </label>
              <button type="submit" className="pagination-goto-btn">{t('table.go')}</button>
            </form>
          )}
          <button
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
            className="pagination-btn"
          >
            {t('actions.next')}
          </button>
        </div>
      )}
    </div>
  );
};

export default DataTable;