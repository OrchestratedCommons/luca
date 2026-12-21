// SPDX-License-Identifier: Apache-2.0
//
// The capture contract targets the chip block (>=1 chip block under the root), with the .map-key clause conditional
// on a surface that still renders one. The check passes with the key absent and a chip block present, and fails with
// neither.
//
// The drawer's map is a chip surface: its Map key retires into the Layers / Style / Configuration sheets and its
// Analysis-layers checkbox becomes the one-tap chip in the bottom-left zone, under the capture root. Two consequences are
// held here on plain DOM (the live drawer is the browser lane's job, LocationMapSurface.capture.browser.test.tsx):
//   Root containment — the chip block is the population: contained in the root and present. A .map-key, where a surface
//        still renders one, must still be inside the root; where none renders, that limb is SKIPPED, never a false failure.
//   Never captured — the analysis-layers control must never be captured. It is present in scope, and every instance under
//        the root sits inside a container the capture strips ALWAYS (the chip zone). A control under the root outside such
//        a container would paint into the PDF, and fails.
// The strip-set join is asserted too: a container the contract calls "stripped" must be in the shipped strip set.

import { describe, it, expect } from 'vitest';
import { assertCaptureContract, type CaptureContractReport } from './captureContract';
import { DEFAULT_STRIP_SET } from './pdfCapture';

interface SurfaceOpts {
  chipBlock?: 'root' | 'scope' | 'none';
  key?: 'root' | 'scope' | 'none';
  toggle?: 'chip' | 'root-bare' | 'none';
}

function surface({ chipBlock = 'root', key = 'none', toggle = 'chip' }: SurfaceOpts) {
  const scope = document.createElement('div');
  scope.className = 'location-boundary-map';
  const root = document.createElement('div');
  root.className = 'map-container';
  scope.appendChild(root);
  const pane = document.createElement('div');
  pane.className = 'leaflet-map-pane';
  root.appendChild(pane);
  const zone = document.createElement('div');
  zone.className = 'map-chip-zone map-chip-zone--bl';
  if (chipBlock === 'root') root.appendChild(zone);
  if (chipBlock === 'scope') scope.appendChild(zone);
  if (toggle === 'chip' && chipBlock !== 'none') {
    const chip = document.createElement('button');
    chip.className = 'zarr-master-chip';
    zone.appendChild(chip);
  }
  if (toggle === 'root-bare') {
    const chip = document.createElement('button');
    chip.className = 'zarr-master-chip';
    root.appendChild(chip);
  }
  if (key !== 'none') {
    const mk = document.createElement('div');
    mk.className = 'map-key';
    (key === 'root' ? root : scope).appendChild(mk);
  }
  return { scope, root };
}

const limbs = (r: CaptureContractReport, clause: string) => r.clauses.filter((c) => c.clause === clause);
const failing = (r: CaptureContractReport) => r.clauses.filter((c) => !c.ok);

describe('the chip block is the capture contract population', () => {
  it('passes when key ABSENT + chip block PRESENT under the root => the contract holds; the key limb is skipped, not failed', () => {
    const { scope, root } = surface({ chipBlock: 'root', key: 'none' });
    const r = assertCaptureContract(root, scope);
    expect(failing(r), JSON.stringify(failing(r))).toEqual([]);
    expect(r.ok).toBe(true);
    const c2 = limbs(r, 'C2');
    expect(c2.some((c) => c.limb === 'positive-control' && c.ok && c.detail.includes('.map-chip-zone'))).toBe(true);
    expect(c2.some((c) => c.limb === 'skipped' && c.detail.includes('.map-key'))).toBe(true);
  });

  it('FAIL: NEITHER a chip block NOR a key => the positive control fails', () => {
    const { scope, root } = surface({ chipBlock: 'none', key: 'none', toggle: 'none' });
    const r = assertCaptureContract(root, scope);
    const f = limbs(r, 'C2').find((c) => c.limb === 'positive-control' && !c.ok);
    expect(f, JSON.stringify(r.clauses)).toBeDefined();
    expect(f!.detail).toContain('.map-chip-zone');
  });

  it('a chip block moved OUT of the root (into scope) => containment fails', () => {
    const { scope, root } = surface({ chipBlock: 'scope' });
    const r = assertCaptureContract(root, scope);
    expect(limbs(r, 'C2').find((c) => c.limb === 'containment' && !c.ok), JSON.stringify(r.clauses)).toBeDefined();
  });

  it('a surface that still renders a key: key inside the root holds; key moved into scope fails the conditional limb', () => {
    const inside = surface({ key: 'root' });
    expect(assertCaptureContract(inside.root, inside.scope).ok).toBe(true);
    const outside = surface({ key: 'scope' });
    const r = assertCaptureContract(outside.root, outside.scope);
    const f = limbs(r, 'C2').find((c) => c.limb === 'conditional' && !c.ok);
    expect(f, JSON.stringify(r.clauses)).toBeDefined();
    expect(f!.detail).toContain('.map-key');
  });
});

describe('the analysis-layers control is never captured', () => {
  it('the one-tap chip inside the stripped chip zone under the root => holds (presence + exclusion)', () => {
    const { scope, root } = surface({ toggle: 'chip' });
    const r = assertCaptureContract(root, scope);
    expect(limbs(r, 'C5').every((c) => c.ok), JSON.stringify(limbs(r, 'C5'))).toBe(true);
  });

  it('a control placed under the root OUTSIDE any stripped container => exclusion fails', () => {
    const { scope, root } = surface({ toggle: 'root-bare' });
    const r = assertCaptureContract(root, scope);
    expect(limbs(r, 'C5').find((c) => c.limb === 'exclusion' && !c.ok), JSON.stringify(limbs(r, 'C5'))).toBeDefined();
  });

  it('no control anywhere in scope => presence fails', () => {
    const { scope, root } = surface({ toggle: 'none' });
    const r = assertCaptureContract(root, scope);
    expect(limbs(r, 'C5').find((c) => c.limb === 'presence' && !c.ok), JSON.stringify(limbs(r, 'C5'))).toBeDefined();
  });
});

describe('the strip-set join: what the contract calls stripped, the capture strips ALWAYS', () => {
  it('.map-chip-zone and .sheet-host are in the shipped strip set with always: true', () => {
    for (const sel of ['.map-chip-zone', '.sheet-host']) {
      const entry = DEFAULT_STRIP_SET.find((e) => e.selector === sel);
      expect(entry, `${sel} must be in DEFAULT_STRIP_SET`).toBeDefined();
      expect(entry!.always, `${sel} must be stripped on both panels`).toBe(true);
    }
  });
});
