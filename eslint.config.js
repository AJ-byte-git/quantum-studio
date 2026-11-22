// ESLint 9 flat config. Run with `npm run lint`.
// Three scopes: the extension host (TypeScript, Node), the webview scripts in
// frontend/media (plain browser JS) and the unit tests in frontend/test (CommonJS, Node).
const js = require('@eslint/js');
const tseslint = require('typescript-eslint');
const globals = require('globals');

module.exports = tseslint.config(
  {
    ignores: ['out/**', 'node_modules/**', '.vscode-test/**', 'frontend/data/**'],
  },
  js.configs.recommended,

  // Extension host
  {
    files: ['frontend/src/**/*.ts'],
    extends: [tseslint.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: {
      // A leading underscore marks a deliberately unused argument or variable.
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      // `any` is used at the JSON / network boundaries (response bodies, caught errors). Kept visible as
      // warnings; replacing every one would be a sweeping rewrite with no behaviour change.
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },

  // Webview scripts: classic <script> files that share one global scope, so a name
  // defined in one file is used in another. `no-undef` and `no-unused-vars` cannot
  // see across files and are off for them.
  {
    files: ['frontend/media/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { ...globals.browser, ...globals.commonjs, acquireVsCodeApi: 'readonly', THREE: 'readonly', katex: 'readonly' },
    },
    rules: {
      'no-undef': 'off',
      'no-unused-vars': 'off',
    },
  },

  // The Bloch spheres are an ES module, loaded lazily with import()
  {
    files: ['frontend/media/bloch-view.js'],
    languageOptions: { sourceType: 'module' },
  },

  // Tests and this config file: CommonJS on Node
  {
    files: ['frontend/test/**/*.js', 'eslint.config.js'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
);
