// SPDX-License-Identifier: Apache-2.0

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => `${c}${c}`).join('') : clean;
  const int = Number.parseInt(full, 16);
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255];
}

function srgbToLinear(v: number): number {
  const x = v / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

function rgbToXyz([r, g, b]: [number, number, number]): [number, number, number] {
  const R = srgbToLinear(r);
  const G = srgbToLinear(g);
  const B = srgbToLinear(b);
  const x = R * 0.4124 + G * 0.3576 + B * 0.1805;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = R * 0.0193 + G * 0.1192 + B * 0.9505;
  return [x, y, z];
}

function fLab(t: number): number {
  const e = 216 / 24389;
  const k = 24389 / 27;
  return t > e ? Math.cbrt(t) : (k * t + 16) / 116;
}

function rgbToLab(rgb: [number, number, number]): [number, number, number] {
  const [x, y, z] = rgbToXyz(rgb);
  const xr = x / 0.95047;
  const yr = y / 1.0;
  const zr = z / 1.08883;
  const fx = fLab(xr);
  const fy = fLab(yr);
  const fz = fLab(zr);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function deltaE76(hexA: string, hexB: string): number {
  const [l1, a1, b1] = rgbToLab(hexToRgb(hexA));
  const [l2, a2, b2] = rgbToLab(hexToRgb(hexB));
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

export function contrastRatio(fg: string, bg: string): number {
  const [fr, fgG, fb] = hexToRgb(fg).map(srgbToLinear);
  const [br, bgG, bb] = hexToRgb(bg).map(srgbToLinear);
  const l1 = fr * 0.2126 + fgG * 0.7152 + fb * 0.0722;
  const l2 = br * 0.2126 + bgG * 0.7152 + bb * 0.0722;
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
