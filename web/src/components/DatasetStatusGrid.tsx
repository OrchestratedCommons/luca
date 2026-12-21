// SPDX-License-Identifier: Apache-2.0
//
// The ONE dataset status grid used by the Settings "Use this setup" confirmation and the Run again dialog:
// a plain table (Dataset | now | next | Read from) with the shared symbol set (= ↑ PC $) and a key listing only
// the symbols that actually appear. Purely presentational: column labels and rows come from the caller, and the
// component keeps no dialog state.

import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import '../styles/DatasetStatusGrid.css';

/** The ONE source-kind label map: turns a dataset source kind into its localized Read-from text and billed/local flags. */
export const fromForTarget = (
  t: (key: string) => string,
  target: 'local' | 's3' | 'folder',
): { text: string; billed: boolean; local: boolean } => {
  if (target === 's3') return { text: t('settings.profiles.fromS3'), billed: true, local: false };
  if (target === 'folder') return { text: t('settings.profiles.fromFolder'), billed: false, local: true };
  return { text: t('settings.profiles.fromLocal'), billed: false, local: true };
};

export const EMISSION_GAS_KEYS: readonly string[] = ['emis_co2', 'emis_ch4', 'emis_n2o'];

export type DatasetStatusSymbol = 'same' | 'newer' | 'local' | 'billed';

export interface DatasetStatusGridRow {
  key: string;
  dataset: string;
  /** 'emissions' places the row under the supplied group heading, after the main rows. */
  group?: 'emissions' | null;
  now: string;
  next: string;
  /** Override for the "next" cell (skipped / refused rows); the date is not shown then. */
  nextText?: string;
  nextTitle?: string;
  nextSymbol?: 'same' | 'newer';
  from: string;
  /** true for a billed WRI-online row: the localized `from` text carries the `$` symbol. */
  billed?: boolean;
  /** true for a row read from this computer or a folder: shows the local chip. */
  local?: boolean;
  /** Optional muted note rendered under the dataset name. */
  note?: string;
}

export interface DatasetStatusGridLabels {
  dataset: string;
  now: string;
  next: string;
  from: string;
}

interface Props {
  labels: DatasetStatusGridLabels;
  rows: DatasetStatusGridRow[];
  /** Heading inserted before the first row whose group is 'emissions'. */
  groupLabel?: string;
  groupTestId?: string;
  testIdPrefix?: string;
  /** Optional note rendered under the symbol key. */
  keyNote?: string;
  /** Replaces the 'same' label in the key and in every '=' cell chip. */
  sameLabel?: string;
}

const SYMBOL_GLYPH: Record<DatasetStatusSymbol, string> = {
  same: '=',
  newer: '↑',
  local: '',
  billed: '$',
};

const SYMBOL_KEY: Record<DatasetStatusSymbol, string> = {
  same: 'symSame',
  newer: 'symNewer',
  local: 'symLocal',
  billed: 'symBilled',
};

const SYMBOL_ORDER: DatasetStatusSymbol[] = ['same', 'newer', 'local', 'billed'];

const StatusSymbol: React.FC<{ kind: DatasetStatusSymbol; label: string }> = ({ kind, label }) => (
  <span
    className={`dataset-status-symbol dataset-status-symbol-${kind}`}
    title={label}
    aria-label={label}
    role="img"
  >
    {kind === 'local' ? (
      <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true" focusable="false" style={{ verticalAlign: '-1px' }}>
        <rect x="1.5" y="2" width="13" height="9" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M5.5 14h5M8 11v3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    ) : SYMBOL_GLYPH[kind]}
  </span>
);

const DatasetStatusGrid: React.FC<Props> = ({
  labels,
  rows,
  groupLabel,
  groupTestId = 'dataset-status-group-emissions',
  testIdPrefix = 'dataset-status',
  keyNote,
  sameLabel,
}) => {
  const { t } = useTranslation('common');
  const titleId = useId();
  const symbolLabel = (kind: DatasetStatusSymbol): string => (
    kind === 'same' ? (sameLabel ?? t('settings.profiles.symSame')) : t(`settings.profiles.${SYMBOL_KEY[kind]}`)
  );
  const symbol = (kind: DatasetStatusSymbol) => <StatusSymbol kind={kind} label={symbolLabel(kind)} />;

  const present = new Set<DatasetStatusSymbol>();
  for (const row of rows) {
    if (row.nextSymbol) present.add(row.nextSymbol);
    if (row.billed) present.add('billed');
    if (row.local) present.add('local');
  }
  const keySymbols = SYMBOL_ORDER.filter((kind) => present.has(kind));

  // The source text for S3 is "WRI online $" (in each language); wrap the literal $ so the symbol itself carries
  // the localized symBilled title/aria-label without duplicating the dollar sign.
  const fromCell = (row: DatasetStatusGridRow) => {
    const valuePieces: React.ReactNode[] = [];
    const markPieces: React.ReactNode[] = [];
    if (row.billed) {
      const at = row.from.lastIndexOf('$');
      if (at >= 0) {
        const before = at > 0 ? row.from.slice(0, at) : '';
        const after = at + 1 < row.from.length ? row.from.slice(at + 1) : '';
        if (before !== '') valuePieces.push(<span key="before">{before}</span>);
        markPieces.push(<span key="billed">{symbol('billed')}</span>);
        if (after !== '') markPieces.push(<span key="after">{after}</span>);
      } else {
        valuePieces.push(<span key="label">{row.from}</span>);
        markPieces.push(<span key="billed">{symbol('billed')}</span>);
      }
    } else {
      valuePieces.push(<span key="label">{row.from}</span>);
    }
    if (row.local) {
      markPieces.push(<React.Fragment key="local-chip">{symbol('local')}</React.Fragment>);
    }
    return (
      <>
        <span className="dataset-status-value">{valuePieces}</span>
        <span className="dataset-status-marks">{markPieces}</span>
      </>
    );
  };

  const isGasRow = (key: string): boolean => EMISSION_GAS_KEYS.includes(key);
  const firstGasIndex = rows.findIndex((row) => isGasRow(row.key));

  return (
    <div className="dataset-status-grid-wrap" data-testid={`${testIdPrefix}-wrap`}>
      <div className="dataset-status-panel">
        <table
          className="dataset-status-grid"
          data-testid={`${testIdPrefix}-grid`}
          aria-describedby={titleId}
        >
          <colgroup>
            <col />
            <col className="c-date" />
            <col className="c-date" />
            <col className="c-from" />
          </colgroup>
          <thead>
            <tr>
              <th>{labels.dataset}</th>
              <th>{labels.now}</th>
              <th>{labels.next}</th>
              <th>{labels.from}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const firstEmission = row.group === 'emissions'
                && rows.findIndex((r) => r.group === 'emissions') === index;
              const gas = isGasRow(row.key);
              return (
                <React.Fragment key={row.key}>
                  {firstEmission && groupLabel ? (
                    <tr className="dataset-status-group" data-testid={groupTestId}>
                      <th scope="rowgroup" colSpan={4}>{groupLabel}</th>
                    </tr>
                  ) : null}
                  {gas && index === firstGasIndex ? (
                    <tr className="dataset-status-subgroup" data-testid={`${testIdPrefix}-subgroup-gas`}>
                      <th scope="rowgroup" colSpan={4}>{t('settings.profiles.gasGroup')}</th>
                    </tr>
                  ) : null}
                  <tr
                    className={gas ? 'is-sub' : undefined}
                    data-testid={`${testIdPrefix}-row-${row.key}`}
                    data-key={row.key}
                  >
                    <td className="dataset-status-name" data-testid={`${testIdPrefix}-dataset-${row.key}`}>
                      {gas ? (
                        <>
                          <span aria-hidden="true">{t(`settings.datasetShortName.${row.key}`)}</span>
                          <span className="visually-hidden">{t(`settings.datasetName.${row.key}`)}</span>
                        </>
                      ) : row.dataset}
                      {row.note ? <span className="dataset-status-row-note">{row.note}</span> : null}
                    </td>
                    <td className="dataset-status-date" data-testid={`${testIdPrefix}-now-${row.key}`}>
                      <span className="dataset-status-value">{row.now}</span>
                      <span className="dataset-status-marks" />
                    </td>
                    <td
                      className="dataset-status-date"
                      data-testid={`${testIdPrefix}-next-${row.key}`}
                      title={row.nextTitle || undefined}
                    >
                      <span className="dataset-status-value">{row.nextText ?? row.next}</span>
                      <span className="dataset-status-marks">
                        {row.nextSymbol ? symbol(row.nextSymbol) : null}
                      </span>
                    </td>
                    <td data-testid={`${testIdPrefix}-from-${row.key}`}>{fromCell(row)}</td>
                  </tr>
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p id={titleId} className="dataset-status-key-title">{t('settings.profiles.symKeyTitle')}</p>
      <ul className="dataset-status-key" data-testid={`${testIdPrefix}-key`}>
        {keySymbols.map((kind) => (
          <li key={kind} data-testid={`${testIdPrefix}-key-${kind}`}>
            {symbol(kind)}
            <span>{symbolLabel(kind)}</span>
          </li>
        ))}
      </ul>
      {keyNote ? <p className="dataset-status-key-note">{keyNote}</p> : null}
    </div>
  );
};

export default DatasetStatusGrid;
