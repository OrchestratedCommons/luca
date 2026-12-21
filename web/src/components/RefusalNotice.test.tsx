// SPDX-License-Identifier: Apache-2.0

// The FOUR-ARM refusal notice.
//
// Every quoted limit is binding_cells VERBATIM for all four arms. The fixture
// uses a DISTINCTIVE binding_cells value that appears in NO config field and is NOT
// derivable from any of them (123,457 is not the analysis working set affordable, not
// the native render bound, not a max_cells setting, not memory_headroom, not
// effective_ceiling). THE DISTINCTIVE VALUE IS THE DISCRIMINATOR: a fixture whose
// binding_cells equalled the config-derived number would pass identically under a
// per-arm /api/meta lookup, proving nothing.
//
// est_render_cells is consumed, never re-derived. Count present gives "needs N
// cells"; None omits the clause while the limit and the term still render. The
// message never prints a count it did not receive.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import RefusalNotice from './RefusalNotice';
import type { BindingTerm } from '../types/results';

const BINDING_CELLS = 123457;
const EST_RENDER_CELLS = 2480000;

function renderArm(bindingTerm: BindingTerm, estRenderCells: number | null) {
  return render(
    <RefusalNotice
      bindingTerm={bindingTerm}
      bindingCells={BINDING_CELLS}
      estRenderCells={estRenderCells}
    />,
  );
}

describe('RefusalNotice — four arms, every quoted limit is binding_cells verbatim', () => {
  it('max_cells — the limit is binding_cells and the term is "max cells at native"', () => {
    renderArm('max_cells', EST_RENDER_CELLS);
    const el = screen.getByText(/123,457/);
    expect(el.textContent).toContain('2,480,000');
    expect(el.textContent).toContain('123,457');
    expect(el.textContent).toContain('max cells at native');
    expect(el.textContent).toContain('Raise it in Settings');
  });

  it('native_render — the limit is binding_cells and the term is the native render share', () => {
    renderArm('native_render', EST_RENDER_CELLS);
    const el = screen.getByText(/123,457/);
    expect(el.textContent).toContain('2,480,000');
    expect(el.textContent).toContain('123,457');
    expect(el.textContent).toContain('the native render share of memory allocated to the application');
  });

  it('analysis_working_set — the limit is binding_cells and the term is the analysis working set share', () => {
    renderArm('analysis_working_set', EST_RENDER_CELLS);
    const el = screen.getByText(/123,457/);
    expect(el.textContent).toContain('2,480,000');
    expect(el.textContent).toContain('123,457');
    expect(el.textContent).toContain('the analysis working set share of memory allocated to the application');
  });

  it('zoom_curve — the required fourth arm (no alternative source): the limit is binding_cells "at this zoom"', () => {
    renderArm('zoom_curve', EST_RENDER_CELLS);
    const el = screen.getByText(/123,457/);
    expect(el.textContent).toContain('2,480,000');
    expect(el.textContent).toContain('123,457 at this zoom');
    expect(el.textContent).toContain('the zoom-adaptive curve');
    expect(el.textContent).toContain('Zoom in to raise it');
  });
});

describe('RefusalNotice — est_render_cells consumed, never re-derived', () => {
  it('count present ⇒ the notice says "needs {{count}} cells"', () => {
    renderArm('native_render', EST_RENDER_CELLS);
    expect(screen.getByText(/needs 2,480,000 cells/)).toBeTruthy();
  });

  it('est_render_cells None ⇒ the count clause is omitted while the limit AND the term still render', () => {
    renderArm('native_render', null);
    const el = screen.getByText(/123,457/);
    // The clause is omitted: no count is printed.
    expect(el.textContent).not.toContain('needs');
    expect(el.textContent).not.toContain('2,480,000');
    // The limit and the term STILL render.
    expect(el.textContent).toContain('123,457');
    expect(el.textContent).toContain('the native render share of memory allocated to the application');
  });

  // The RENDERED term must come from the `common` namespace
  // (enums.bindingTerm.*), never the raw enum value leaking into a
  // user-facing sentence. The es locale is the discriminator: the es common label
  // ('la curva adaptativa al zoom') differs from both the en label and the raw member
  // name, so a wrong-namespace lookup would render the raw value and this test goes red.
  it('the rendered term resolves from the common namespace (es locale) — never the raw enum value', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });
    render(
      <I18nextProvider i18n={esI18n}>
        <RefusalNotice
          bindingTerm="zoom_curve"
          bindingCells={BINDING_CELLS}
          estRenderCells={EST_RENDER_CELLS}
        />
      </I18nextProvider>,
    );
    const el = screen.getByText(/123,457/);
    const term = esI18n.t('enums.bindingTerm.zoom_curve', { ns: 'common' });
    expect(term).not.toBe('zoom_curve'); // the es label is a real translation, not the key
    expect(el.textContent).toContain(term);
    expect(el.textContent).not.toContain('zoom_curve'); // the raw enum member never renders
  });

  it('negative control — web/src never re-derives the cell math', () => {
    // The bytes-per-render-cell constant (194.2, BYTES_PER_RENDER_CELL) appears NOWHERE
    // in the production client tree, with render_budget_bytes as the SAME-POPULATION
    // positive control proving the grep can match (types/results.ts carries it as a
    // required wire field). A zero without a positive control is an opinion. Test files
    // are EXCLUDED from the population: the assertions here reference the tokens, so
    // including tests would make the check self-falsifying by construction.
    const root = join(process.cwd(), 'src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) walk(abs);
        else if (entry.name.includes('.test.')) continue; // tests excluded — see above
        else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) files.push(abs);
      }
    };
    walk(root);
    const joined = files.map((f) => readFileSync(f, 'utf-8')).join('\n');
    expect(joined).not.toContain('194.2');
    expect(joined).not.toContain('BYTES_PER_RENDER_CELL');
    expect(joined).toContain('render_budget_bytes');
  });
});
