// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from "vitest";
import { fmtISODate, alertTintClass, validateAndClampRange, HA, pct, csvHa, finiteNumberOrNull } from "./format";

describe('HA (2dp)', () => {
  it('renders exactly 2 dp incl trailing zeros', () => expect(HA(1)).toBe('1.00'));
  it('renders 2 dp for fractionals', () => expect(HA(1.5)).toBe('1.50'));
});

describe('locale-aware HA', () => {
  it('en keeps dot decimal (explicit)', () => expect(HA(1234.5, 'en')).toBe('1,234.50'));
  it('es formats to 2 fraction digits', () => expect(HA(1.5, 'es')).toMatch(/1[.,]50/));
  it('pt formats to 2 fraction digits', () => expect(HA(1.5, 'pt')).toMatch(/1[.,]50/));
  it('fr formats to 2 fraction digits', () => expect(HA(1.5, 'fr')).toMatch(/1[.,]50/));
  it('id formats to 2 fraction digits', () => expect(HA(1.5, 'id')).toMatch(/1[.,]50/));
  it('falls back to active i18n locale when omitted', () => expect(HA(1)).toBe('1.00'));
});

describe('pct (whole-% supersession)', () => {
  it('returns whole-number percentage', () => expect(pct(1, 8)).toBe('13%'));
  it('guards div-by-zero', () => expect(pct(5, 0)).toBe('—'));
  it('keeps exact whole percentages unchanged', () => expect(pct(1, 4)).toBe('25%'));
  it('rounds repeating decimals to nearest integer', () => expect(pct(1, 3)).toBe('33%'));
  it('small share shows <1%', () => expect(pct(8.11, 5000)).toBe('<1%'));
  it('zero share shows 0%', () => expect(pct(0, 5000)).toBe('0%'));
  it('one percent is not below the threshold', () => expect(pct(50, 5000)).toBe('1%'));
});

describe('csvHa (4dp)', () => {
  it('rounds to 4 dp', () => expect(csvHa(1.23456789)).toBe(1.2346));
  it('keeps integers bare and drops trailing zeros', () => {
    expect(csvHa(5)).toBe(5); expect(csvHa(1.2)).toBe(1.2);
  });
  it('maps null/NaN/Infinity to NaN', () => {
    expect(Number.isNaN(csvHa(null))).toBe(true);
    expect(Number.isNaN(csvHa(Infinity))).toBe(true);
  });
});

describe("fmtISODate", () => {
  it("formats a date string correctly without UTC drift", () => {
    const formatted = fmtISODate("2026-01-01");
    expect(formatted).toContain("2026");
    expect(formatted).not.toContain("2025");
  });

  it('accepts an explicit non-en locale and still contains the year', () => {
    expect(fmtISODate('2026-01-01', 'fr')).toContain('2026');
  });

  it("returns dashes on null/undefined/empty string", () => {
    expect(fmtISODate(null)).toBe("—");
    expect(fmtISODate(undefined)).toBe("—");
    expect(fmtISODate("")).toBe("—");
  });
});

describe('finiteNumberOrNull', () => {
  it('returns finite numbers and blanks nullish/non-finite values', () => {
    expect(finiteNumberOrNull(2)).toBe(2);
    expect(finiteNumberOrNull(null)).toBeNull();
    expect(finiteNumberOrNull(undefined)).toBeNull();
    expect(finiteNumberOrNull(Number.NaN)).toBeNull();
  });
});

describe("alertTintClass", () => {
  it("returns affirmative class for strictly positive values", () => {
    expect(alertTintClass(5)).toBe("alerts-cell--present");
    expect(alertTintClass(0.1)).toBe("alerts-cell--present");
  });

  it("returns empty string for non-positive or nullish values", () => {
    expect(alertTintClass(0)).toBe("");
    expect(alertTintClass(-1)).toBe("");
    expect(alertTintClass(null)).toBe("");
    expect(alertTintClass(undefined)).toBe("");
  });
});

describe("validateAndClampRange", () => {
  it("returns the original dates if they are in bounds", () => {
    const range = validateAndClampRange("2026-02-01", "2026-05-01", "2026-01-01", "2026-06-30");
    expect(range).toEqual({ start: "2026-02-01", end: "2026-05-01" });
  });

  it("clamps start to floor if start < floor", () => {
    const range = validateAndClampRange("2025-12-15", "2026-05-01", "2026-01-01", "2026-06-30");
    expect(range).toEqual({ start: "2026-01-01", end: "2026-05-01" });
  });

  it("clamps end to stamp if end > stamp", () => {
    const range = validateAndClampRange("2026-02-01", "2026-07-15", "2026-01-01", "2026-06-30");
    expect(range).toEqual({ start: "2026-02-01", end: "2026-06-30" });
  });

  it("returns null if start > end", () => {
    const range = validateAndClampRange("2026-05-01", "2026-02-01", "2026-01-01", "2026-06-30");
    expect(range).toBeNull();
  });

  it("returns null if start/end become invalid after clamping", () => {
    // Start 2026-07-01 is not below the floor, so it is not clamped; end 2026-05-01 is not
    // above the stamp. Start is after end, so the result is null.
    const range = validateAndClampRange("2026-07-01", "2026-05-01", "2026-01-01", "2026-06-30");
    expect(range).toBeNull();
  });
});
