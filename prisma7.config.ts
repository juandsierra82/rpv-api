import { existsSync } from 'node:fs'
import { defineConfig } from 'prisma/config'

// Prisma does not load .env on its own. Use Node's built-in loader (no dotenv needed).
if (existsSync('.env')) process.loadEnvFile('.env')

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: process.env.DATABASE_URL,
    // `prisma migrate dev` checks new migrations in this scratch database (README section 10).
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
})
