import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/tests/**/*.test.ts'],
    setupFiles: ['src/tests/setup-env.ts'],
    globalSetup: ['src/tests/global-setup.ts'],
    // Integration tests share one PostgreSQL test database, so files run sequentially.
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
