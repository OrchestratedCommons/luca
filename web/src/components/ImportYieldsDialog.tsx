// SPDX-License-Identifier: Apache-2.0
//
// "Import yields": a CSV of yields for an EXISTING emissions-factors list. The user picks a file, chooses the name and
// yield columns on the same field-map surface the upload uses (the backend resolver proposes them), and sees the
// server's preview (matched / unmatched / invalid / unfinished / out-of-window rows, the years it adds, how many stored
// yields it replaces). The commit is all or nothing: while the preview carries a refusal the commit button is
// disabled, and the server refuses the same file by name. Every fact comes from the server preview.

import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { commitYieldImport, inspectUpload, previewYieldImport } from '../api/endpoints';
import type { FieldMapMethod, FieldMapProposal, FieldMapTarget, YieldImportCommitted, YieldImportPreview } from '../types/results';
import { useModalFocus } from '../hooks/useModalFocus';
import FieldMapSurface from './FieldMapSurface';
import '../styles/RerunDialog.css';

interface Props {
  listId: string;
  listName: string;
  onClose: () => void;
  /** Called after the yields were written, so the caller can refresh what it shows. */
  onImported?: (done: YieldImportCommitted) => void;
}

const TARGETS = ['location_name', 'crop_yield'];
const ROW_LIST_MAX = 10;

const ImportYieldsDialog: React.FC<Props> = ({ listId, listName, onClose, onImported }) => {
  const { t } = useTranslation('lists');
  const [file, setFile] = useState<File | null>(null);
  const [proposal, setProposal] = useState<FieldMapProposal | null>(null);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<YieldImportPreview | null>(null);
  // The file + column choice the shown preview was computed for: the commit is enabled only for that same choice and
  // sends exactly it.
  const [previewOf, setPreviewOf] = useState<{ file: File; selection: Record<string, string> } | null>(null);
  // Latest-wins (as useVizStatuses): a response of a superseded preview or inspect neither sets state nor clears busy.
  const requestIdRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<YieldImportCommitted | null>(null);

  const dialogRef = useModalFocus<HTMLDivElement>(() => { if (!busy) onClose(); });

  const cols = (override: Record<string, string>) => ({
    ...(override.crop_yield ? { yield_column: override.crop_yield } : {}),
    ...(override.location_name ? { name_column: override.location_name } : {}),
  });
  const errorText = (err: unknown) => (err instanceof ApiError ? t(`yieldImport.refusal.${err.code}`, { defaultValue: err.message }) : String(err));

  const runPreview = async (f: File, override: Record<string, string>) => {
    const requestId = ++requestIdRef.current;
    const selection = cols(override);
    setBusy(true);
    setError(null);
    try {
      const result = await previewYieldImport(listId, f, selection);
      if (requestId !== requestIdRef.current) return;
      setPreview(result);
      setPreviewOf({ file: f, selection });
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setPreview(null);
      setPreviewOf(null);
      setError(errorText(err));
    } finally {
      if (requestId === requestIdRef.current) setBusy(false);
    }
  };

  const onPick = async (picked: File | null) => {
    const requestId = ++requestIdRef.current;
    setFile(picked);
    setProposal(null);
    setPreview(null);
    setPreviewOf(null);
    setChosen({});
    setError(null);
    if (!picked) { setBusy(false); return; }
    try {
      const next = await inspectUpload(picked);
      if (requestId !== requestIdRef.current) return;
      // Only the two targets a yield file maps; the backend resolver proposed them (nothing is matched here).
      setProposal({ ...next, targets: next.targets.filter((r) => TARGETS.includes(r.target)).map((r) => ({
        ...r, required: r.target === 'crop_yield', group: null })) });
    } catch {
      if (requestId !== requestIdRef.current) return;
      setProposal(null);      // the preview below still runs on the server's own resolution
    }
    await runPreview(picked, {});
  };

  const targetColumn = (target: string): string =>
    chosen[target] ?? proposal?.targets.find((r) => r.target === target)?.column ?? '';
  const methodOf = (row: FieldMapTarget): FieldMapMethod => (chosen[row.target] ? 'override' : row.method);
  const setTargetColumn = (target: string, column: string) => {
    const next = { ...chosen };
    if (column) next[target] = column; else delete next[target];
    setChosen(next);
    if (file) void runPreview(file, next);
  };

  const onCommit = async () => {
    if (!previewOf || !preview?.can_commit) return;
    setBusy(true);
    setError(null);
    try {
      const result = await commitYieldImport(listId, previewOf.file, previewOf.selection);
      setDone(result);
      onImported?.(result);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const previewIsCurrent = !!previewOf && previewOf.file === file
    && JSON.stringify(previewOf.selection) === JSON.stringify(cols(chosen));

  const rowsLine = (rows: number[]) => {
    const shown = rows.slice(0, ROW_LIST_MAX).join(', ');
    return rows.length > ROW_LIST_MAX ? `${shown}, … (${rows.length})` : shown;
  };

  return (
    <div className="rerun-dialog-backdrop" role="presentation">
      <div ref={dialogRef} tabIndex={-1} className="rerun-dialog" role="dialog" aria-modal="true"
           aria-labelledby="import-yields-title" data-testid="import-yields-dialog">
        <h2 id="import-yields-title">{t('yieldImport.title', { name: listName })}</h2>
        {done ? (
          <p data-testid="import-yields-done" role="status">
            {t('yieldImport.done', { count: done.written, replaced: done.replaced })}
            {done.new_years.length > 0 ? ` ${t('yieldImport.doneNewYears', { years: done.new_years.join(', ') })}` : ''}
          </p>
        ) : (
          <>
            <p>{t('yieldImport.intro')}</p>
            <label className="rerun-ack">
              {t('yieldImport.chooseFile')}
              <input type="file" accept=".csv,text/csv" data-testid="import-yields-file" disabled={busy}
                     onChange={(e) => { void onPick(e.target.files?.[0] ?? null); }} />
            </label>
            {proposal && proposal.targets.length > 0 && (
              <FieldMapSurface
                proposal={proposal}
                showAdvanced
                onShowAdvanced={() => undefined}
                targetColumn={targetColumn}
                methodOf={methodOf}
                setTargetColumn={setTargetColumn}
                confidentlyMapped
                missingRequiredTargets={[]}
                suppressCompletion
              />
            )}
            {preview && (
              <div data-testid="import-yields-preview">
                <p data-testid="import-yields-counts">
                  {t('yieldImport.counts', { matched: preview.matched, replaced: preview.replaced })}
                  {preview.new_years.length > 0 ? ` ${t('yieldImport.newYears', { years: preview.new_years.join(', ') })}` : ''}
                </p>
                {preview.refusals.map((r) => (
                  <p key={r.code} className="rerun-error" role="alert" data-testid="import-yields-refusal">{t(`yieldImport.refusal.${r.code}`, { defaultValue: r.message })}</p>
                ))}
                {preview.unmatched.length > 0 && (
                  <p data-testid="import-yields-unmatched">{t('yieldImport.unmatched', { rows: rowsLine(preview.unmatched.map((u) => u.row)) })}</p>
                )}
                {preview.invalid.some((u) => u.reason === 'blank') && (
                  <p data-testid="import-yields-blank">{t('yieldImport.blank', { rows: rowsLine(preview.invalid.filter((u) => u.reason === 'blank').map((u) => u.row)) })}</p>
                )}
                {preview.invalid.some((u) => u.reason !== 'blank') && (
                  <p data-testid="import-yields-invalid">{t('yieldImport.invalid', { rows: rowsLine(preview.invalid.filter((u) => u.reason !== 'blank').map((u) => u.row)) })}</p>
                )}
                {preview.unfinished.length > 0 && (
                  <p data-testid="import-yields-unfinished">{t('yieldImport.unfinished', { rows: rowsLine(preview.unfinished.map((u) => u.row)) })}</p>
                )}
                {preview.out_of_window.length > 0 && (
                  <p data-testid="import-yields-out-of-window">{t('yieldImport.outOfWindow', { years: preview.out_of_window.map((o) => o.year).join(', ') })}</p>
                )}
              </div>
            )}
          </>
        )}
        {error && <p className="rerun-error" role="alert" data-testid="import-yields-error">{t('yieldImport.failed', { message: error })}</p>}
        <div className="rerun-actions">
          <button type="button" onClick={onClose} disabled={busy}>{done ? t('yieldImport.close') : t('rerun.cancel')}</button>
          {!done && (
            <button type="button" className="rerun-confirm" data-testid="import-yields-commit" onClick={onCommit}
                    disabled={busy || !preview || !preview.can_commit || !previewIsCurrent}>
              {t('yieldImport.commit')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default ImportYieldsDialog;
