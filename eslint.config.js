// @ts-check
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import { createNodeResolver, importX } from 'eslint-plugin-import-x';
import tseslint from 'typescript-eslint';

/**
 * Fixtures are deliberately broken code used by tests/integration/boundaries to prove that the
 * rules below fire. They are ignored by normal linting and linted explicitly with `ignore: false`.
 */
const BOUNDARY_FIXTURES = 'tests/integration/boundaries/fixtures/**';

export default defineConfig(
  globalIgnores([
    '**/node_modules/**',
    '**/dist/**',
    '**/.turbo/**',
    '**/coverage/**',
    BOUNDARY_FIXTURES,
  ]),

  js.configs.recommended,

  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  // Module boundary enforcement (see README "Module boundaries").
  {
    files: ['**/*.ts', '**/*.js'],
    extends: [importX.flatConfigs.recommended],
    settings: {
      'import-x/extensions': ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'],
      'import-x/external-module-folders': ['node_modules', 'node_modules/@types'],
      'import-x/parsers': { '@typescript-eslint/parser': ['.ts', '.mts', '.cts'] },
      // The built-in resolver, taught that "./x.js" in TypeScript source means "./x.ts".
      // (The "typescript" preset of eslint-plugin-import-x would need an extra resolver package.)
      'import-x/resolver-next': [
        createNodeResolver({
          extensions: ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json'],
          extensionAlias: {
            '.js': ['.ts', '.js'],
            '.mjs': ['.mts', '.mjs'],
            '.cjs': ['.cts', '.cjs'],
          },
        }),
      ],
    },
    rules: {
      // A package must not reach into another package through a relative path.
      'import-x/no-relative-packages': 'error',
      // A package may only import what its own package.json declares.
      'import-x/no-extraneous-dependencies': [
        'error',
        {
          // Tooling and tests may use devDependencies; production source may not.
          devDependencies: ['**/*.test.ts', '**/vitest.config.ts', 'eslint.config.js'],
          optionalDependencies: false,
          peerDependencies: false,
        },
      ],
      // Cycles between modules make boundaries meaningless.
      'import-x/no-cycle': 'error',
      // Packages are consumed only through their public entry point.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@open-platform/*/*'],
              message:
                'Import workspace packages only through their public entry point (for example "@open-platform/errors"), never through a deep path.',
            },
          ],
        },
      ],
    },
  },
);
