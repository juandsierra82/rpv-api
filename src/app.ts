import http from 'node:http'
import { ApolloServer } from '@apollo/server'
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer'
import { expressMiddleware } from '@as-integrations/express5'
import cors from 'cors'
import express, { type ErrorRequestHandler, type RequestHandler } from 'express'
import type { SignInLinkService } from './auth/signInLinks.ts'
import type { AuthService } from './auth/authService.ts'
import { authenticate, requireUser } from './auth/middleware.ts'
import { fileAccess } from './fileAccess.ts'
import type { FileStorage } from './fileStore.ts'
import type { CognitoAdmin } from './auth/cognitoAdmin.ts'
import {
  costLimit,
  depthLimit,
  filesLimit,
  graphqlLimit,
  MAX_QUERY_COST,
  MAX_QUERY_DEPTH,
  redeemSignInLinkLimit,
} from './limits.ts'
import { createAuthRouter } from './auth/router.ts'
import type { PrismaClient } from './generated/prisma/client.ts'
import { createAccess } from './graphql/access.ts'
import type { GraphQLContext } from './graphql/context.ts'
import { authPlugin } from './graphql/authPlugin.ts'
import { createAssignmentsByProject } from './graphql/assignmentsByProject.ts'
import { createDocumentsByResource } from './graphql/documentsByResource.ts'
import { createNotesByRecord } from './graphql/notesByRecord.ts'
import { createTransactionsByTransactee } from './graphql/transactionsByTransactee.ts'
import { createFormatError } from './graphql/errors.ts'
import { loggingPlugin } from './graphql/loggingPlugin.ts'
import { schema } from './graphql/schema.ts'
import { logError, requestLogger } from './logging/requestLogger.ts'

export interface AppOptions {
  prisma: PrismaClient
  authService: AuthService
  signInLinks: SignInLinkService
  corsOrigins: string[]
  /** Serves the stored files (see fileStore.ts). */
  files: RequestHandler
  /** Uploads straight to S3; null with FILES_STORAGE=local. */
  fileStorage: FileStorage | null
  /** Cognito accounts for invites; null with mock sign-in. */
  cognitoAdmin: CognitoAdmin | null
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
  files,
  fileStorage,
  cognitoAdmin,
  apiUrl,
  isProduction,
}: AppOptions) {
  const app = express()
  const httpServer = http.createServer(app)

  const apollo = new ApolloServer<GraphQLContext>({
    schema,
    introspection: !isProduction,
    formatError: createFormatError(isProduction),
    validationRules: [depthLimit(MAX_QUERY_DEPTH), costLimit(MAX_QUERY_COST)],
    // Lets in-flight requests finish when the server shuts down.
    plugins: [ApolloServerPluginDrainHttpServer({ httpServer }), loggingPlugin, authPlugin],
  })
  await apollo.start()

  app.disable('x-powered-by')
  // In production CloudFront and Caddy sit in front: req.ip is the visitor's address from
  // X-Forwarded-For, two proxies deep (see limits.ts). Direct to Caddy it's still the visitor.
  if (isProduction) app.set('trust proxy', 2)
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

  app.use('/files', filesLimit, requireUser, fileAccess(prisma), files)

  app.use(
    '/graphql',
    graphqlLimit,
    redeemSignInLinkLimit,
    expressMiddleware(apollo, {
      context: ({ res }) => {
        const access = createAccess(prisma, res.locals.currentUser)
        return Promise.resolve({
          prisma,
          currentUser: res.locals.currentUser,
          authService,
          signInLinks,
          access,
          requestLog: res.locals.requestLog,
          apiUrl,
          fileStorage,
          cognitoAdmin,
          documentsByResource: createDocumentsByResource(prisma, access),
          assignmentsByProject: createAssignmentsByProject(prisma),
          transactionsByTransactee: createTransactionsByTransactee(prisma),
          notesByRecord: createNotesByRecord(prisma),
        })
      },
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
