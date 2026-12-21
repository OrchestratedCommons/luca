// SPDX-License-Identifier: Apache-2.0
//
// The sheets as a closed union. A tab is identified by its SheetId — a NAME — never by an ordinal.
//
// Each chip appears here exactly once: aria-owns, keyboard traversal and every zone list derive from
// the union, so removing an id here makes the removal total (a leftover reference cannot compile) and
// adding one makes it total in the same way.
// - There is no separate 'status'/View chip: the Live-zoom chip is the sole control of the live-zoom
//   panel and both opens and closes it. Two controls for one panel would be one piece of state with
//   two writers.
// - 'datasets' is a chip whose sheet lists each dataset in use with a date-only stamp.
// - 'clear' is a chip on every surface that shows one Location. Its sheet carries the two clear actions
//   (Clear, Hard clear) with their plain-language explanations; the calls behind them live in one
//   shared hook (hooks/useVizClear.ts).
export type SheetId = 'config' | 'datasets' | 'style' | 'basemap' | 'time' | 'layers' | 'clear';
