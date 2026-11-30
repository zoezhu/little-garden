import js from '@eslint/js';
import globals from 'globals';

const rules = {
  ...js.configs.recommended.rules,
  'no-unused-vars': [
    'error',
    { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_', ignoreRestSiblings: true },
  ],
  'no-empty': ['error', { allowEmptyCatch: true }],
};

export default [
  { ignores: ['node_modules/**', 'release/**', 'artifacts/**', 'assets/**'] },
  {
    files: ['src/**/*.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.browser },
    rules,
  },
  {
    files: ['src/**/*.cjs', 'scripts/**/*.cjs', 'test/**/*.cjs'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs', globals: globals.node },
    rules,
  },
  // QA tools serialize renderer callbacks into Electron's browser context.
  { files: ['scripts/**/*.cjs'], languageOptions: { globals: globals.browser } },
];
