// SPDX-License-Identifier: Apache-2.0
// Halt & commit asks first (the MapClearDialog alertdialog), says what is kept for the state, and is
// disabled while the saving step shows.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import i18n from '../lib/i18n';
import type { AnalysisProgressItem, UploadJobStatus } from '../types/results';
import { AnalysingView } from './NewListShell.views';

const P1 = (over: Partial<AnalysisProgressItem> = {}): AnalysisProgressItem => ({
  ids: ['post2020', 'alerts'], label_keys: ['results.postTab', 'tab.recentDisturbanceAlerts'],
  done: 10, total: 10, state: 'done', ...over,
});
const EF = (over: Partial<AnalysisProgressItem> = {}): AnalysisProgressItem => ({
  ids: ['ef'], label_keys: ['tab.emissionsFactor'], done: 3, total: 10, state: 'running', ...over,
});
const status = (over: Partial<UploadJobStatus>): UploadJobStatus => ({
  job_id: 'j', state: 'analysing', records_total: 10, records_processed: 4, locations_ok: null, locations_error: null,
  report_ready: false, records: null, list_id: 'l', run_id: null, list_status: null, computed: null, total: null,
  code: null, message: null, detail: null, ...over,
});

const onHalt = vi.fn();
const view = (s: UploadJobStatus) => render(
  <I18nextProvider i18n={i18n}>
    <AnalysingView jobStatus={s} softNote={null} onCancel={() => {}} onHalt={onHalt} />
  </I18nextProvider>,
);
const haltButton = () => screen.getByRole('button', { name: i18n.t('upload.haltAndCommit', { ns: 'lists' }) });

describe('Halt & commit confirmation', () => {
  beforeEach(async () => {
    onHalt.mockReset();
    await i18n.changeLanguage('en');
  });

  it('opens an alertdialog and does not halt until confirmed', () => {
    view(status({ analysis_progress: [P1({ done: 4, state: 'running' }), EF({ done: 0, state: 'pending' })], progress_step: 'analysing' }));
    fireEvent.click(haltButton());
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(onHalt).not.toHaveBeenCalled();
    expect(screen.getByTestId('halt-confirm-message').textContent).toBe(i18n.t('upload.haltConfirmBody', { ns: 'lists' }));
  });

  it('Cancel returns to the screen without halting', () => {
    view(status({ analysis_progress: [P1({ done: 4, state: 'running' })], progress_step: 'analysing' }));
    fireEvent.click(haltButton());
    expect(screen.getByTestId('halt-confirm-cancel').textContent).toBe('Keep analyzing');
    fireEvent.click(screen.getByTestId('halt-confirm-cancel'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onHalt).not.toHaveBeenCalled();
  });

  it('Confirm calls the existing halt once and closes', () => {
    view(status({ analysis_progress: [P1({ done: 4, state: 'running' })], progress_step: 'analysing' }));
    fireEvent.click(haltButton());
    fireEvent.click(screen.getByTestId('halt-confirm-confirm'));
    expect(onHalt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('in the EF pass the body names what is kept, with the server numbers', () => {
    view(status({ analysis_progress: [P1(), EF()], progress_step: 'analysing' }));
    fireEvent.click(haltButton());
    const text = screen.getByTestId('halt-confirm-message').textContent ?? '';
    expect(text).toBe(i18n.t('upload.haltConfirmBodyEf', { ns: 'lists', done: 3, total: 10 }));
    expect(text).toContain('3 of 10');
  });

  it('is disabled while the saving step shows', () => {
    view(status({ analysis_progress: [P1(), EF({ done: 10, state: 'done' })], progress_step: 'saving' }));
    expect((haltButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(haltButton());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each(['es', 'fr', 'id', 'pt'])('the dialog copy is translated in %s', async (lng) => {
    await i18n.changeLanguage(lng);
    for (const k of ['haltConfirmTitle', 'haltConfirmBody', 'haltConfirmBodyEf', 'haltConfirmConfirm', 'haltConfirmBack']) {
      const en = i18n.getFixedT('en', 'lists')(`upload.${k}`);
      expect(i18n.t(`upload.${k}`, { ns: 'lists' })).not.toBe(en);
    }
  });
});
