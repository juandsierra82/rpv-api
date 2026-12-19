import http from 'node:http'
import { ApolloServer } from '@apollo/server'
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer'
import { expressMiddleware } from '@as-integrations/express5'
import cors from 'cors'
import express, { type ErrorRequestHandler } from 'express'
import type { AuthService } from './auth/authService.ts'
import { authenticate } from './auth/middleware.ts'
import { createAuthRouter } from './auth/router.ts'
import type { PrismaClient } from './generated/prisma/client.ts'
import type { GraphQLContext } from './graphql/context.ts'
import { createFormatError } from './graphql/errors.ts'
import { schema } from './graphql/schema.ts'

export interface AppOptions {
  prisma: PrismaClient
  authService: AuthService
  corsOrigins: string[]
  isProduction: boolean
}

/**
 * Builds the Express app:
 *   GET  /health   – server and database check
 *   GET  /auth/me  – who is calling (auth module)
 *   POST /graphql  – GraphQL API (GET opens Apollo Sandbox outside production)
 */
export async function createApp({ prisma, authService, corsOrigins, isProduction }: AppOptions) {
  const app = express()
  const httpServer = http.createServer(app)

  const apollo = new ApolloServer<GraphQLContext>({
    schema,
    introspection: !isProduction,
    formatError: createFormatError(isProduction),
    // Lets in-flight requests finish when the server shuts down.
    plugins: [ApolloServerPluginDrainHttpServer({ httpServer })],
  })
  await apollo.start()

  app.disable('x-powered-by')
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
    '/graphql',
    expressMiddleware(apollo, {
      context: ({ res }) => Promise.resolve({ prisma, currentUser: res.locals.currentUser }),
    }),
  )

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' })
  })

  const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    console.error(error)
    res.status(500).json({ error: 'Internal server error' })
  }
  app.use(errorHandler)

  return { app, httpServer, apollo }
}
