// SPDX-License-Identifier: Apache-2.0

/**
 * CSSOM/CCSSStyleDeclaration normalizes an assigned color to `rgb(r, g, b)`
 * form, so `el.style.backgroundColor === '#c6ec6a'` can never match. Compare in
 * this normalized space instead: read back the element's style, or normalize
 * the expected hex with hexToRgb() and compare both as rgb() strings.
 */
export function hexToRgb(hex: string): string {
  const cleaned = hex.replace(/^#/, '');
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned;
  const value = parseInt(full, 16);
  const r = (value >> 16) & 0xff;
  const g = (value >> 8) & 0xff;
  const b = value & 0xff;
  return `rgb(${r}, ${g}, ${b})`;
}

function rgbTriple(str: string): [number, number, number] | null {
  // Accept rgb()/rgba() with any whitespace; ignore any alpha channel.
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(str);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Find an element whose assigned background color equals the given hex (normalized). */
export function findByBackground(
  elements: ArrayLike<Element>,
  hex: string,
): Element | undefined {
  const expected = rgbTriple(hexToRgb(hex));
  return Array.from(elements).find((el) => {
    const actual = rgbTriple((el as HTMLElement).style?.backgroundColor ?? '');
    return !!expected && !!actual && actual[0] === expected[0] && actual[1] === expected[1] && actual[2] === expected[2];
  });
}
