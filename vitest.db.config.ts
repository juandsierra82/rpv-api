import { defineConfig } from 'vitest/config'

/** `yarn test:db`: tests on a real, temporary Postgres (src/test/db/postgres.ts). */
export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    globalSetup: ['src/test/db/postgres.ts'],
    restoreMocks: true,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
})
