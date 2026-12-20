import type { AuthService } from './auth/authService.ts'
import { createCognitoAuthService } from './auth/cognitoAuthService.ts'
import { createMockAuthService } from './auth/mockAuthService.ts'
import { createSignInLinkService, withSignInLinks } from './auth/signInLinks.ts'
import { env, isProduction } from './config/env.ts'
import { createApp } from './app.ts'
import { createPrismaClient } from './db/prisma.ts'
import type { PrismaClient } from './generated/prisma/client.ts'

function createAuthProvider(prisma: PrismaClient): AuthService {
  if (env.authProvider === 'cognito') {
    const { userPoolId, clientId, domain } = env.cognito
    if (!userPoolId || !clientId || !domain) {
      throw new Error(
        'AUTH_PROVIDER=cognito needs COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID and COGNITO_DOMAIN.',
      )
    }
    return createCognitoAuthService(prisma, { userPoolId, clientId, domain })
  }
  if (isProduction) {
    throw new Error(
      'The mock auth service is for local development only. Set AUTH_PROVIDER=cognito.',
    )
  }
  if (!env.mockAuthSecret) {
    throw new Error(
      'Missing MOCK_AUTH_SECRET. Copy it from .env.example into .env and set a random value.',
    )
  }
  return createMockAuthService(prisma, env.mockAuthSecret, env.mockTokenTtlSeconds)
}

const prisma = createPrismaClient(env.databaseUrl, env.logDbQueries)
const signInLinks = createSignInLinkService(prisma, env.signInLinkSecret, env.frontendUrl)

const { httpServer, apollo } = await createApp({
  prisma,
  authService: withSignInLinks(createAuthProvider(prisma), signInLinks),
  signInLinks,
  corsOrigins: env.corsOrigins,
  filesDir: env.filesDir,
  apiUrl: env.apiUrl,
  isProduction,
})

httpServer.listen(env.port, () => {
  console.log(`RPV API ready:`)
  console.log(`  GraphQL  http://localhost:${String(env.port)}/graphql`)
  console.log(`  Health   http://localhost:${String(env.port)}/health`)
  console.log(`  Auth     ${env.authProvider}`)
})

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down…`)
  await apollo.stop()
  await prisma.$disconnect()
  process.exit(0)
}

process.once('SIGINT', () => void shutdown('SIGINT'))
process.once('SIGTERM', () => void shutdown('SIGTERM'))
