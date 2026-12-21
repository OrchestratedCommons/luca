// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  EF_LEGEND_TICK_YEARS,
  EF_PALETTE,
  EF_PALETTE_FIRST,
  EF_PALETTE_LAST,
  efLegendBar,
  efRangeColors,
  efYearColor,
} from './efPalette';

const TABLE =
  '0d0887 220690 330597 3c049b 4c02a1 6300a7 7401a8 7a02a8 8104a7 8f0da4 a21d9a b02991 b42e8d ba3388 c5407e d14e72 da5b69 de6164 e26561 e97257 f2844b f79143 f9983e fa9e3b fdae32 fdc328 fbd324 f9dc24 f5eb27 f0f921'
    .split(' ')
    .map((h) => `#${h}`);

// matplotlib 3.10.9 `plasma` sampled at 256 positions (the banded palette design, CIEDE2000 boundary rows).
const PLASMA = [
  '#0d0887','#100788','#130789','#16078a','#19068c','#1b068d','#1d068e','#20068f','#220690','#240691','#260591','#280592','#2a0593','#2c0594','#2e0595','#2f0596','#310597','#330597','#350498','#370499','#38049a','#3a049a','#3c049b','#3e049c','#3f049c','#41049d','#43039e','#44039e','#46039f','#48039f','#4903a0','#4b03a1','#4c02a1','#4e02a2','#5002a2','#5102a3','#5302a3','#5502a4','#5601a4','#5801a4','#5901a5','#5b01a5','#5c01a6','#5e01a6','#6001a6','#6100a7','#6300a7','#6400a7','#6600a7','#6700a8','#6900a8','#6a00a8','#6c00a8','#6e00a8','#6f00a8','#7100a8','#7201a8','#7401a8','#7501a8','#7701a8','#7801a8','#7a02a8','#7b02a8','#7d03a8','#7e03a8','#8004a8','#8104a7','#8305a7','#8405a7','#8606a6','#8707a6','#8808a6','#8a09a5','#8b0aa5','#8d0ba5','#8e0ca4','#8f0da4','#910ea3','#920fa3','#9410a2','#9511a1','#9613a1','#9814a0','#99159f','#9a169f','#9c179e','#9d189d','#9e199d','#a01a9c','#a11b9b','#a21d9a','#a31e9a','#a51f99','#a62098','#a72197','#a82296','#aa2395','#ab2494','#ac2694','#ad2793','#ae2892','#b02991','#b12a90','#b22b8f','#b32c8e','#b42e8d','#b52f8c','#b6308b','#b7318a','#b83289','#ba3388','#bb3488','#bc3587','#bd3786','#be3885','#bf3984','#c03a83','#c13b82','#c23c81','#c33d80','#c43e7f','#c5407e','#c6417d','#c7427c','#c8437b','#c9447a','#ca457a','#cb4679','#cc4778','#cc4977','#cd4a76','#ce4b75','#cf4c74','#d04d73','#d14e72','#d24f71','#d35171','#d45270','#d5536f','#d5546e','#d6556d','#d7566c','#d8576b','#d9586a','#da5a6a','#da5b69','#db5c68','#dc5d67','#dd5e66','#de5f65','#de6164','#df6263','#e06363','#e16462','#e26561','#e26660','#e3685f','#e4695e','#e56a5d','#e56b5d','#e66c5c','#e76e5b','#e76f5a','#e87059','#e97158','#e97257','#ea7457','#eb7556','#eb7655','#ec7754','#ed7953','#ed7a52','#ee7b51','#ef7c51','#ef7e50','#f07f4f','#f0804e','#f1814d','#f1834c','#f2844b','#f3854b','#f3874a','#f48849','#f48948','#f58b47','#f58c46','#f68d45','#f68f44','#f79044','#f79143','#f79342','#f89441','#f89540','#f9973f','#f9983e','#f99a3e','#fa9b3d','#fa9c3c','#fa9e3b','#fb9f3a','#fba139','#fba238','#fca338','#fca537','#fca636','#fca835','#fca934','#fdab33','#fdac33','#fdae32','#fdaf31','#fdb130','#fdb22f','#fdb42f','#fdb52e','#feb72d','#feb82c','#feba2c','#febb2b','#febd2a','#febe2a','#fec029','#fdc229','#fdc328','#fdc527','#fdc627','#fdc827','#fdca26','#fdcb26','#fccd25','#fcce25','#fcd025','#fcd225','#fbd324','#fbd524','#fbd724','#fad824','#fada24','#f9dc24','#f9dd25','#f8df25','#f8e125','#f7e225','#f7e425','#f6e626','#f6e826','#f5e926','#f5eb27','#f4ed27','#f3ee27','#f3f027','#f2f227','#f1f426','#f1f525','#f0f724','#f0f921'
];
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const nearestPlasma = (hex: string): number => {
  const c = rgb(hex);
  let best = 0;
  let bd = Infinity;
  PLASMA.forEach((p, i) => {
    const q = rgb(p);
    const d = (c[0] - q[0]) ** 2 + (c[1] - q[1]) ** 2 + (c[2] - q[2]) ** 2;
    if (d < bd) { bd = d; best = i; }
  });
  return best;
};

describe('efPalette table', () => {
  it('pins the 30 banded hexes', () => {
    expect(EF_PALETTE_FIRST).toBe(2001);
    expect(EF_PALETTE_LAST).toBe(2030);
    for (let y = 2001; y <= 2030; y++) expect(EF_PALETTE[y]).toBe(TABLE[y - 2001]);
    expect(efYearColor(2030)).toBe('#f0f921');
    expect(efYearColor(2001)).toBe('#0d0887');
    expect(efYearColor(2025)).toBe('#fdae32');
  });
  it('a shown range trims the table by slicing, never rescales', () => {
    const years = [2006, 2007, 2008, 2009, 2010];
    expect(efRangeColors(years)).toEqual(TABLE.slice(5, 10));
  });
  it('is monotone along plasma: strictly increasing, 2001 lowest, 2030 highest', () => {
    const pos = TABLE.map(nearestPlasma);
    for (let i = 1; i < pos.length; i++) expect(pos[i]).toBeGreaterThan(pos[i - 1]);
    expect(pos[0]).toBe(Math.min(...pos));
    expect(pos[29]).toBe(Math.max(...pos));
  });
  it('criterion (ii): each span-edge step is <= 1.5x the mean of its neighbour steps', () => {
    // dE00 (CIEDE2000, scikit-image 0.25.2) boundary rows (the banded palette design), flat=0.59:
    // [step, neighbour-mean] per boundary 2005/06, 2010/11, 2015/16, 2020/21, 2025/26.
    const rows = [[3.5, 2.67], [5.28, 4.01], [7.4, 6.24], [8.98, 6.7], [8.42, 6.34]];
    for (const [step, nb] of rows) expect(step).toBeLessThanOrEqual(1.5 * nb);
  });
  it('legend ticks: every 5th year and both ends, colours equal the range colours', () => {
    expect(EF_LEGEND_TICK_YEARS).toBe(5);
    const bar = efLegendBar([2006, 2007, 2008, 2009, 2010, 2011, 2012]);
    expect(bar.ticks).toEqual([2006, 2010, 2012]);
    expect(bar.swatches.map((s) => s.color)).toEqual(efRangeColors([2006, 2007, 2008, 2009, 2010, 2011, 2012]));
  });
});
