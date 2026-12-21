// SPDX-License-Identifier: Apache-2.0

/**
 * Boundary and halo colours are FREE colours; the quick picks are a THEME PACK saved with the configuration.
 *
 * A closed palette would have carried two meanings in one set: six of the old eight entries were data-layer hues, so
 * layer identity and stroke choice collided and some stroke colours sat very close to zarr layer colours. Users now
 * pick any colour, and the eight quick-pick hexes are a "theme" pack that goes with the saved config.
 *
 * TWO RULES, TWO PLACES. A user's colour is validated for FORMAT only (`isHexColor`), and warned about, never refused, when it
 * sits near a data hue (`nearDataHue`). The DEFAULT pack must clear the data hues by construction (`pickSeparationFailures`).
 *
 * This file is a lib source scanned by the i18n guard: it carries no user-facing copy.
 */

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** True for any `#rrggbb` colour (either case). The only validation a user's colour gets. */
export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value);
}

/** The data-layer hues a DEFAULT quick pick must stay clear of: every tokens.css `--luc-data-*` layer colour (palette.test.ts
 *  holds the two equal). Parcels and selection are the boundary and halo defaults themselves, not data layers. */
export const DATA_LAYER_HUES: readonly string[] = [
  '#177e4e', // --luc-data-sbtn
  '#6366f1', // --luc-data-jrc
  '#ff1db4', // --luc-data-tcl
  '#c92a6d', // --luc-data-alert-highest
  '#b23168', // --luc-data-alert-mid1
  '#c14d80', // --luc-data-alert-mid2
  '#e0699a', // --luc-data-alert-mid3
  '#f6c2d6', // --luc-data-alert-low
];

/** CIEDE2000 separation the DEFAULT pack must hold: from every data hue under normal vision and
 *  under deutan and protan simulation, and between picks. Slots 1-2 (the boundary and halo defaults) style different objects and
 *  are exempt from the pairwise limb. */
export const PICK_SEPARATION = { dataNormal: 20, dataCvd: 9, pairwise: 12 } as const;

export const THEME_PACK_SIZE = 8;

/** The default quick-pick pack: slot 1 is the boundary default (--luc-data-parcels), slot 2 the halo default (--luc-selection). */
export const DEFAULT_THEME_PACK: readonly string[] = [
  '#c6ec6a',
  '#ffd400',
  '#ffffff',
  '#000000',
  '#f97316',
  '#b45309',
  '#7dd3fc',
  '#0ea5e9',
];

/** True for exactly THEME_PACK_SIZE `#rrggbb` colours. */
export function isThemePack(value: unknown): value is string[] {
  return Array.isArray(value) && value.length === THEME_PACK_SIZE && value.every((v) => isHexColor(v));
}

type Lab = readonly [number, number, number];
type Row = readonly [number, number, number];
type Cvd = 'deutan' | 'protan' | 'tritan';

/** Machado, Oliveira & Fernandes (2009) full-severity simulation matrices, applied in linear sRGB. */
const CVD_MATRIX: Record<Cvd, readonly [Row, Row, Row]> = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  // Machado 2009 tritanopia, severity 1.0 (the line and the
  // Alerts high tint must separate under tritan too).
  tritan: [[0.01775, 0.10945, 0.87262], [0.08775, 0.83075, 0.0815], [-0.01176, 0.01998, 0.99178]],
};

const toLinear = (channel: number): number => {
  const v = channel / 255;
  return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92;
};

/** sRGB `#rrggbb` -> CIE L*a*b* (D65), optionally through a colour-vision-deficiency simulation. */
export function hexToLab(hex: string, cvd?: Cvd): Lab {
  let rgb = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16)));
  if (cvd) {
    const m = CVD_MATRIX[cvd];
    rgb = m.map((row) => Math.max(0, Math.min(1, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2])));
  }
  const [r, g, b] = rgb;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047);
  const y = f(r * 0.2126 + g * 0.7152 + b * 0.0722);
  const z = f((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const toRad = (degrees: number): number => (degrees * Math.PI) / 180;
const toDeg = (radians: number): number => (radians * 180) / Math.PI;

/** CIEDE2000 colour difference between two L*a*b* colours (Sharma, Wu & Dalal 2005; palette.test.ts holds their pair 1). */
export function ciede2000Lab(lab1: Lab, lab2: Lab): number {
  const [L1, a1, b1] = lab1;
  const [L2, a2, b2] = lab2;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cb7 = ((C1 + C2) / 2) ** 7;
  const G = 0.5 * (1 - Math.sqrt(Cb7 / (Cb7 + 25 ** 7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const hue = (ap: number, bp: number): number => (ap === 0 && bp === 0 ? 0 : (toDeg(Math.atan2(bp, ap)) + 360) % 360);
  const h1p = hue(a1p, b1);
  const h2p = hue(a2p, b2);
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    const dh = h2p - h1p;
    dhp = Math.abs(dh) <= 180 ? dh : dh > 180 ? dh - 360 : dh + 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(toRad(dhp / 2));
  const Lbp = (L1 + L2) / 2;
  const Cbp = (C1p + C2p) / 2;
  let hbp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbp = (h1p + h2p) / 2;
    else hbp = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
  }
  const T = 1
    - 0.17 * Math.cos(toRad(hbp - 30))
    + 0.24 * Math.cos(toRad(2 * hbp))
    + 0.32 * Math.cos(toRad(3 * hbp + 6))
    - 0.2 * Math.cos(toRad(4 * hbp - 63));
  const dTheta = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const Cbp7 = Cbp ** 7;
  const RC = 2 * Math.sqrt(Cbp7 / (Cbp7 + 25 ** 7));
  const SL = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const SC = 1 + 0.045 * Cbp;
  const SH = 1 + 0.015 * Cbp * T;
  const RT = -Math.sin(toRad(2 * dTheta)) * RC;
  return Math.sqrt((dLp / SL) ** 2 + (dCp / SC) ** 2 + (dHp / SH) ** 2 + RT * (dCp / SC) * (dHp / SH));
}

/** CIEDE2000 between two `#rrggbb` colours, optionally both through the same CVD simulation. */
export function deltaE2000(hexA: string, hexB: string, cvd?: Cvd): number {
  return ciede2000Lab(hexToLab(hexA, cvd), hexToLab(hexB, cvd));
}

/** The nearest data-layer hue when `hex` sits within PICK_SEPARATION.dataNormal of it, else null. Drives the Style warning. */
export function nearDataHue(hex: string): string | null {
  if (!isHexColor(hex)) return null;
  let nearest: string | null = null;
  let best = Infinity;
  for (const hue of DATA_LAYER_HUES) {
    const d = deltaE2000(hex, hue);
    if (d < best) {
      best = d;
      nearest = hue;
    }
  }
  return best < PICK_SEPARATION.dataNormal ? nearest : null;
}

/** Every way `pack` breaks the default-pack separation rule, one line each; [] when the rule holds. */
export function pickSeparationFailures(pack: readonly string[]): string[] {
  const out: string[] = [];
  pack.forEach((pick, i) => {
    for (const hue of DATA_LAYER_HUES) {
      const normal = deltaE2000(pick, hue);
      if (normal < PICK_SEPARATION.dataNormal) out.push(`${i + 1} ${pick} ~ ${hue} normal ${normal.toFixed(1)}`);
      for (const cvd of ['deutan', 'protan'] as const) {
        const d = deltaE2000(pick, hue, cvd);
        if (d < PICK_SEPARATION.dataCvd) out.push(`${i + 1} ${pick} ~ ${hue} ${cvd} ${d.toFixed(1)}`);
      }
    }
    for (let j = i + 1; j < pack.length; j += 1) {
      if (i === 0 && j === 1) continue;
      const d = deltaE2000(pick, pack[j]);
      if (d < PICK_SEPARATION.pairwise) out.push(`${i + 1}/${j + 1} ${pick} ~ ${pack[j]} pairwise ${d.toFixed(1)}`);
    }
  });
  return out;
}
