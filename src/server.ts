import { createMockAuthService } from './auth/mockAuthService.ts'
import { env, isProduction } from './config/env.ts'
import { createApp } from './app.ts'
import { createPrismaClient } from './db/prisma.ts'

if (isProduction) {
  throw new Error(
    'No production auth provider is configured yet; the mock auth service is dev-only.',
  )
}
if (!env.mockAuthSecret) {
  throw new Error(
    'Missing MOCK_AUTH_SECRET. Copy it from .env.example into .env and set a random value.',
  )
}

const prisma = createPrismaClient(env.databaseUrl, env.logDbQueries)

const { httpServer, apollo } = await createApp({
  prisma,
  authService: createMockAuthService(env.mockAuthSecret, env.mockTokenTtlSeconds),
  corsOrigins: env.corsOrigins,
  filesDir: env.filesDir,
  isProduction,
})

httpServer.listen(env.port, () => {
  console.log(`RPV API ready:`)
  console.log(`  GraphQL  http://localhost:${String(env.port)}/graphql`)
  console.log(`  Health   http://localhost:${String(env.port)}/health`)
})

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down…`)
  await apollo.stop()
  await prisma.$disconnect()
  process.exit(0)
}

process.once('SIGINT', () => void shutdown('SIGINT'))
process.once('SIGTERM', () => void shutdown('SIGTERM'))
