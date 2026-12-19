import type { AuthUser } from '../auth/authService.ts'
import type { PrismaClient } from '../generated/prisma/client.ts'

export interface GraphQLContext {
  prisma: PrismaClient
  /** Set by the auth middleware: the mock user until OAuth is connected, null when anonymous. */
  currentUser: AuthUser | null
}
