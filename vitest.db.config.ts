import { defineConfig } from 'vitest/config'

/** `yarn test:db`: tests on a real, temporary Postgres (src/test/db/postgres.ts). */
export default defineConfig({
  test: {
    // The deploy script's test is in both runs, so either one notices if the other is removed.
    include: ['src/**/*.db.test.ts', 'deploy/**/*.test.ts'],
    globalSetup: ['src/test/db/postgres.ts'],
    restoreMocks: true,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
})
