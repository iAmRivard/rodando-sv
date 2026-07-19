import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 12_000,
    hookTimeout: 12_000,
    coverage: {
      reporter: ['text', 'html'],
    },
  },
});
