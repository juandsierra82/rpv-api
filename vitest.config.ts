import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    restoreMocks: true,
    // Vite resolves `graphql` to its development build; loading Apollo through Vite too keeps a
    // single copy of graphql, so Apollo's `instanceof GraphQLError` checks work in tests.
    server: { deps: { inline: ['@apollo/server'] } },
  },
})
