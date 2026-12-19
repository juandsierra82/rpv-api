import { mockAuthService } from './auth/authService.ts'
import { env, isProduction } from './config/env.ts'
import { createApp } from './app.ts'
import { createPrismaClient } from './db/prisma.ts'

const prisma = createPrismaClient(env.databaseUrl)

const { httpServer, apollo } = await createApp({
  prisma,
  authService: mockAuthService,
  corsOrigins: env.corsOrigins,
  isProduction,
})

httpServer.listen(env.port, () => {
  console.log(`RPV API ready:`)
  console.log(`  GraphQL  http://localhost:${String(env.port)}/graphql`)
  console.log(`  Health   http://localhost:${String(env.port)}/health`)
})

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down…`)
  await apollo.stop() // also closes the HTTP server and waits for open requests
  await prisma.$disconnect()
  process.exit(0)
}

process.once('SIGINT', () => void shutdown('SIGINT'))
process.once('SIGTERM', () => void shutdown('SIGTERM'))
