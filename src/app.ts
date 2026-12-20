import http from 'node:http'
import { ApolloServer } from '@apollo/server'
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer'
import { expressMiddleware } from '@as-integrations/express5'
import cors from 'cors'
import express, { type ErrorRequestHandler } from 'express'
import type { SignInLinkService } from './auth/signInLinks.ts'
import type { AuthService } from './auth/authService.ts'
import { authenticate, requireUser } from './auth/middleware.ts'
import { fileAccess } from './fileAccess.ts'
import { createAuthRouter } from './auth/router.ts'
import type { PrismaClient } from './generated/prisma/client.ts'
import { createAccess } from './graphql/access.ts'
import type { GraphQLContext } from './graphql/context.ts'
import { authPlugin } from './graphql/authPlugin.ts'
import { createDocumentsByResource } from './graphql/documentsByResource.ts'
import { createFormatError } from './graphql/errors.ts'
import { loggingPlugin } from './graphql/loggingPlugin.ts'
import { schema } from './graphql/schema.ts'
import { logError, requestLogger } from './logging/requestLogger.ts'

export interface AppOptions {
  prisma: PrismaClient
  authService: AuthService
  signInLinks: SignInLinkService
  corsOrigins: string[]
  filesDir: string
  apiUrl: string
  isProduction: boolean
}

/**
 * Builds the Express app:
 *   GET  /health   – server and database check
 *   GET  /auth/me  – who is calling (401 without a valid Bearer token)
 *   GET  /files/*  – stored document files (401 without a valid Bearer token)
 *   POST /graphql  – GraphQL API (GET opens Apollo Sandbox outside production)
 */
export async function createApp({
  prisma,
  authService,
  signInLinks,
  corsOrigins,
  filesDir,
  apiUrl,
  isProduction,
}: AppOptions) {
  const app = express()
  const httpServer = http.createServer(app)

  const apollo = new ApolloServer<GraphQLContext>({
    schema,
    introspection: !isProduction,
    formatError: createFormatError(isProduction),
    // Lets in-flight requests finish when the server shuts down.
    plugins: [ApolloServerPluginDrainHttpServer({ httpServer }), loggingPlugin, authPlugin],
  })
  await apollo.start()

  app.disable('x-powered-by')
  app.use(requestLogger)
  app.use(cors({ origin: corsOrigins, credentials: true }))
  app.use(express.json({ limit: '1mb' }))
  app.use(authenticate(authService))

  app.get('/health', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`
      res.json({ status: 'ok', database: 'ok' })
    } catch {
      res.status(503).json({ status: 'error', database: 'unreachable' })
    }
  })

  app.use('/auth', createAuthRouter())

  app.use(
    '/files',
    requireUser,
    fileAccess(prisma),
    express.static(filesDir, { index: false, dotfiles: 'deny', fallthrough: true }),
  )

  app.use(
    '/graphql',
    expressMiddleware(apollo, {
      context: ({ res }) =>
        Promise.resolve({
          prisma,
          currentUser: res.locals.currentUser,
          authService,
          signInLinks,
          access: createAccess(prisma, res.locals.currentUser),
          requestLog: res.locals.requestLog,
          apiUrl,
          documentsByResource: createDocumentsByResource(prisma),
        }),
    }),
  )

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' })
  })

  const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    logError('Unhandled error', error)
    res.status(500).json({ error: 'Internal server error' })
  }
  app.use(errorHandler)

  return { app, httpServer, apollo }
}
