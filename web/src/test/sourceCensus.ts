// SPDX-License-Identifier: Apache-2.0
//
// A source census must look at code, not at prose.
//
// Several guards in this codebase assert that some literal does NOT appear in a source file: one
// forbids new numeric literals for the presence floor; another forbids a hardcoded provider
// attribution in the basemap registry. Both are about what the code does.
//
// But the comment that explains such a guard has to name the very thing the guard forbids — you
// cannot document "no hardcoded Copernicus attribution" without writing those words — so a naive
// census matches its own explanation and goes red on a correct file. A watcher and its subject
// share a vocabulary.
//
// The helper is shared rather than copied per test: a repeating functional pattern is a
// consolidation trigger at the second occurrence.
//
// Limit: this strips comments lexically. It does not parse. A `//` inside a string literal, or a
// `/*` inside a regex, would be treated as a comment start. That is correct for the files it is
// used on and it is NOT safe as a general-purpose stripper — check your file before reaching for it.

/** Strip block comments and line comments so a census counts CODE only. */
export function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .map((line) => line.replace(/\s*\/\/.*$/, ''))
    .join('\n');
}
