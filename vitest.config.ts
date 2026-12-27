import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'deploy/**/*.test.ts'],
    // Needs Postgres: `yarn test:db`.
    exclude: [...configDefaults.exclude, 'src/**/*.db.test.ts'],
    restoreMocks: true,
    // Vite resolves `graphql` to its development build; loading what uses it through Vite too
    // keeps a single copy, so checks like `instanceof GraphQLError` work in tests.
    server: { deps: { inline: ['@apollo/server', '@as-integrations/express5', /@graphql-tools/] } },
  },
})
