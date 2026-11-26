import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
    env: { KASICA_MODE: 'mock', MOZAIK_API_KEY: '', MOZAIK_PROJECT_KEY: '' },
  },
});
