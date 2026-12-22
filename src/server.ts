import type { AuthService } from './auth/authService.ts'
import { createCognitoAuthService } from './auth/cognitoAuthService.ts'
import { createMockAuthService } from './auth/mockAuthService.ts'
import { createSignInLinkService, withSignInLinks } from './auth/signInLinks.ts'
import { env, isProduction } from './config/env.ts'
import { createApp } from './app.ts'
import { createPrismaClient } from './db/prisma.ts'
import { createS3Files, localFileStore, type FileStorage } from './fileStore.ts'
import { createCognitoAdmin } from './auth/cognitoAdmin.ts'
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

/** Serving /files, plus uploads when the files are in S3 (FILES_STORAGE=s3). */
function createFiles(): {
  handler: ReturnType<typeof localFileStore>
  storage: FileStorage | null
} {
  if (env.filesStorage === 's3') {
    if (!env.s3Bucket) throw new Error('FILES_STORAGE=s3 needs S3_BUCKET.')
    return createS3Files({ bucket: env.s3Bucket, region: env.awsRegion })
  }
  return { handler: localFileStore(env.filesDir), storage: null }
}

const files = createFiles()

const prisma = createPrismaClient(env.databaseUrl, env.logDbQueries)
const signInLinks = createSignInLinkService(prisma, env.signInLinkSecret, env.frontendUrl)

const cognitoAdmin =
  env.authProvider === 'cognito' && env.cognito.userPoolId
    ? createCognitoAdmin({ userPoolId: env.cognito.userPoolId, region: env.awsRegion })
    : null

const { httpServer, apollo } = await createApp({
  prisma,
  authService: withSignInLinks(createAuthProvider(prisma), signInLinks),
  signInLinks,
  corsOrigins: env.corsOrigins,
  files: files.handler,
  fileStorage: files.storage,
  cognitoAdmin,
  apiUrl: env.apiUrl,
  isProduction,
})

httpServer.listen(env.port, () => {
  console.log(`RPV API ready:`)
  console.log(`  GraphQL  http://localhost:${String(env.port)}/graphql`)
  console.log(`  Health   http://localhost:${String(env.port)}/health`)
  console.log(`  Auth     ${env.authProvider}`)
  console.log(
    `  Files    ${env.filesStorage === 's3' ? `s3://${env.s3Bucket ?? ''}/files/` : env.filesDir}`,
  )
})

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down…`)
  await apollo.stop()
  await prisma.$disconnect()
  process.exit(0)
}

process.once('SIGINT', () => void shutdown('SIGINT'))
process.once('SIGTERM', () => void shutdown('SIGTERM'))
