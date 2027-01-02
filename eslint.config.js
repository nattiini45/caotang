import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

/** The browser globals `packages/sdk/src` may not touch (see the last block). */
const SDK_BROWSER_GLOBALS = ['window', 'document', 'indexedDB', 'localStorage', 'sessionStorage', 'navigator', 'location', 'self'];

export default tseslint.config(
  // The app's own build outputs beside `dist`: the mobile mode and the desktop account mode write `dist-mobile` and
  // `dist-account`, and linting a bundle is noise. `.gitignore` already keeps them out of the tree.
  { ignores: ['**/dist/**', '**/dist-mobile/**', '**/dist-account/**', '**/node_modules/**', '**/coverage/**', '**/playwright-report/**', '**/test-results/**', '.claude/**', '.qoder/**', '.local/**', 'site/stageshow-kit/**', 'mobile/android/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always'],
    },
  },
  {
    // `tools/` and the desktop shell's `scripts/` are Node CLI code. The block above scopes `globals.node` to
    // `**/*.{ts,tsx}`, so a plain `.mjs` file there would be linted with no Node
    // globals at all and `Buffer`/`process`/`console` would be `no-undef`. This block gives the root the globals and nothing else: the
    // TypeScript-only rules and the `no-console` budget above stay scoped to the
    // app and packages, where they were written.
    files: ['tools/**/*.mjs', 'apps/desktop-shell/scripts/**/*.mjs', 'perf/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  {
    // `@caotang/import-core` runs in a `'self'` Worker and in Node as well as on the main thread, so a page global (or `DOMParser`,
    // which Workers lack) would work in one host and fail in the others (import-core.md §1).
    files: ['packages/import-core/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...[...SDK_BROWSER_GLOBALS, 'DOMParser'].map((name) => ({ name, message: `@caotang/import-core runs in Workers and Node; ${name} is not there. Take what you need from the reader.` })),
      ],
    },
  },
  {
    // `@caotang/sdk` runs in Node: a script, a CLI or CI, with no window. The block above gives every TypeScript file the browser's
    // globals, so a browser API there would lint clean and fail at runtime. The names below are the ones that tie code to a page or to
    // the browser's storage; `globalThis.<name>` is the same reach by another route, so it is closed too.
    files: ['packages/sdk/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...SDK_BROWSER_GLOBALS.map((name) => ({ name, message: `@caotang/sdk runs in Node, which has no ${name}. Take it from the caller, or leave the feature to the app.` })),
      ],
      'no-restricted-properties': [
        'error',
        ...SDK_BROWSER_GLOBALS.map((property) => ({ object: 'globalThis', property, message: `@caotang/sdk runs in Node, which has no ${property}.` })),
      ],
    },
  },
  {
    // `@caotang/extensions` is headless and never evaluates a bundle (extensions.md §9, §11): no store, gateway, vault or app import,
    // no DOM or Worker global, and no `eval` or `new Function`, so the reader can never become the executor the spec forbids.
    files: ['packages/extensions/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@caotang/store', '@caotang/store/*', '@caotang/gateway', '@caotang/gateway/*', '@caotang/crypto', '@caotang/crypto/*'], message: '@caotang/extensions is headless: it reads bytes the app hands it, never the store, the providers or the vault.' },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...SDK_BROWSER_GLOBALS.map((name) => ({ name, message: `@caotang/extensions is headless; ${name} ties it to a page.` })),
        { name: 'eval', message: '@caotang/extensions never evaluates anything a bundle holds.' },
      ],
    },
  },
  {
    // `@caotang/import-rtf` runs in a `'self'` Worker and in Node as well as on the main thread, so a page global (or `DOMParser`,
    // which Workers lack) would work in one host and fail in the others (issue #274).
    files: ['packages/import-rtf/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...[...SDK_BROWSER_GLOBALS, 'DOMParser'].map((name) => ({ name, message: `@caotang/import-rtf runs in Workers and Node; ${name} is not there.` })),
      ],
    },
  },
);
