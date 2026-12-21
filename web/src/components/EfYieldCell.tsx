// SPDX-License-Identifier: Apache-2.0

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

interface EfYieldCellProps {
  /** Saves the yield; rejects with a message to show beside the input. */
  onSave: (yieldKgHa: number) => Promise<void>;
}

/** A yield above zero with at most four decimals (the contract's precision). */
const YIELD_PATTERN = /^\d+(\.\d{1,4})?$/;

/** "Add yield" on a Yield-needed row: an inline input that saves one location's yield for the shown year. */
const EfYieldCell: React.FC<EfYieldCellProps> = ({ onSave }) => {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async () => {
    const text = value.trim();
    if (!YIELD_PATTERN.test(text) || !Number.isFinite(Number(text)) || Number(text) <= 0) {
      setProblem(t('ef.yield.invalid'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await onSave(Number(text));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : t('ef.yield.saveFailed'));
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <span className="ef-yield-needed">
        <span>{t('ef.status.yieldNeeded')}</span>
        <button type="button" className="action-button" title={t('ef.yield.addHint')} onClick={() => setOpen(true)}>
          {t('ef.yield.add')}
        </button>
      </span>
    );
  }
  return (
    <span className="ef-yield-needed">
      <input
        className="ef-yield-input"
        type="text"
        inputMode="decimal"
        aria-label={t('ef.yield.inputLabel')}
        value={value}
        disabled={busy}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
        autoFocus
      />
      <button type="button" className="action-button" disabled={busy} onClick={() => void submit()}>
        {t('ef.yield.save')}
      </button>
      {problem && <span className="error-text" role="alert">{problem}</span>}
    </span>
  );
};

export default EfYieldCell;
