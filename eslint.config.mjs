// Minimal, auto-fixable readability rules (R-525): split multi-var declarations, require braces on
// multi-line control flow, deduplicate and group imports, and add breathing room between blocks.
// Formatting details (quotes, semicolons, line wrapping) stay in Prettier.
import stylistic from '@stylistic/eslint-plugin'
import simpleImportSort from 'eslint-plugin-simple-import-sort'
import tseslint from 'typescript-eslint'

export default [
  {
    ignores: [
      'node_modules/**',
      '.output/**',
      '.test-output/**',
      'src-tauri/**',
      '.claude/**',
      '.local-backups/**',
      '.next/**',
      '.codex-remote-attachments/**',
      'docs/**',
    ],
  },
  {
    files: ['{src,tests,scripts}/**/*.{ts,tsx,mjs}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      '@stylistic': stylistic,
      'simple-import-sort': simpleImportSort,
    },
    rules: {
      'one-var': ['error', 'never'],
      curly: ['error', 'multi-line'],
      'no-duplicate-imports': 'error',
      'simple-import-sort/imports': [
        'error',
        {
          groups: [
            // Node built-ins and external packages.
            ['^node:', '^@?\\w'],
            // Shared pure-logic and contract modules.
            ['^(\\.\\./)+(src/)?shared/'],
            // Same-layer and child relative imports (excluding CSS).
            ['^\\.\\.(?!/?$)', '^\\.\\./?$', '^\\./(?=.*/)(?!/?$)', '^\\.(?!/?$)', '^\\./?$'],
            // Side-effect and CSS imports last.
            ['^\\u0000', '\\.css$'],
          ],
        },
      ],
      '@stylistic/lines-between-class-members': [
        'error',
        'always',
        { exceptAfterSingleLine: true },
      ],
      '@stylistic/padding-line-between-statements': [
        'error',
        { blankLine: 'always', prev: 'import', next: '*' },
        { blankLine: 'any', prev: 'import', next: 'import' },
        {
          blankLine: 'always',
          prev: '*',
          next: ['function', 'class', 'interface', 'type', 'multiline-export'],
        },
        {
          blankLine: 'always',
          prev: ['function', 'class', 'interface', 'type', 'multiline-export'],
          next: '*',
        },
        { blankLine: 'any', prev: 'type', next: 'type' },
      ],
    },
  },
  {
    // R-692: mistakes that types alone let through: a promise nobody waits for, waiting for what is no promise, and a
    // switch that leaves out a case. These read the types of the whole program, so they only cover what tsconfig does.
    files: ['{src,tests}/**/*.{ts,tsx}'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        { allowForKnownSafeCalls: [{ from: 'package', name: ['test', 'it', 'describe', 'suite'], package: 'node:test' }] },
      ],
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: true },
      ],
    },
  },
  {
    // CSS cascade order in main.tsx is significant: style.css -> video-player.css -> themes.css.
    files: ['src/ui/main.tsx'],
    rules: {
      'simple-import-sort/imports': 'off',
    },
  },
]
