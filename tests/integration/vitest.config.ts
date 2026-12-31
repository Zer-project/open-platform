import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['boundaries/**/*.test.ts', 'adr/**/*.test.ts'],
    // Linting with the typed config boots the TypeScript project service, which is slow once.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
