import type { AuthService, AuthUser } from '../auth/authService.ts'
import type { PrismaClient } from '../generated/prisma/client.ts'
import type { RequestLog } from '../logging/requestLogger.ts'
import type { DocumentsByResource } from './documentsByResource.ts'

export interface GraphQLContext {
  prisma: PrismaClient
  currentUser: AuthUser | null
  authService: AuthService
  requestLog: RequestLog
  documentsByResource: DocumentsByResource
}
