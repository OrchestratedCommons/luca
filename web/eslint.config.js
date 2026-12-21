// SPDX-License-Identifier: Apache-2.0
//
// Lint for the web client: the React hooks rules, at warn. `npm run lint` reports them and exits 0 on warnings;
// the production build does not run it. Other rules named in eslint-disable comments are not enabled here, so
// those comments are inert (unused-directive reports are off for that reason).

import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  { ignores: ['dist/**', 'node_modules/**', 'test/gridWireNegative/**'] },
  {
    files: ['src/**/*.{ts,tsx}', 'test/**/*.ts', 'test/**/*.tsx'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks, '@typescript-eslint': tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      'react-hooks/rules-of-hooks': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
];
