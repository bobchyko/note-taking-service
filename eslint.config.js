// ESLint flat config. Type-checked rules catch unawaited promises and unsafe `any`,
// the two mistakes most likely to hide a bug in an async Express + SQL codebase.
import eslint from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'coverage/', 'node_modules/', 'drizzle/'] },
  eslint.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      // A leading underscore marks a parameter that must exist but is not used, such as the
      // fourth argument Express needs to recognise an error handler.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      // Express 5 forwards a rejected async handler to the error handler, so passing an async
      // function where a void callback is expected is safe for route handlers.
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { arguments: false } },
      ],
    },
  },
  // This file is not part of the TypeScript project, so type-aware rules cannot run on it.
  { files: ['**/*.js'], extends: [tseslint.configs.disableTypeChecked] },
  {
    // supertest types response bodies as `any`; tests assert on their contents directly.
    files: ['test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
  prettier,
);
