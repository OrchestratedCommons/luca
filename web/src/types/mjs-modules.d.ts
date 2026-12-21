// SPDX-License-Identifier: Apache-2.0

declare module '*.mjs' {
  export function isIgnorable(text: string): boolean;
  export function scanText(source: string): Array<{ line: number; text: string }>;
  export function scanFile(absPath: string): Array<{ line: number; text: string; file: string }>;
  export function listScannedFiles(): string[];
  export function isUiSlotName(name: string): boolean;
  export function isUserFacingCopy(
    text: string,
    context?: { kind?: 'property' | 'jsx-attr' | 'assignment'; propertyName?: string; strongUiContext?: boolean },
  ): boolean;
  export const SOURCE_EXCLUDE_SUFFIXES: string[];
  export function britishSpellingsInText(text: string): string[];
  export function britishSpellingsInEnValues(
    localeDir: string,
    only?: string[] | null,
  ): Array<{ file: string; path: string; word: string; text: string }>;
  export function britishSpellingsInMarkdown(
    guideDir: string,
  ): Array<{ file: string; line: number; word: string; text: string }>;
}
