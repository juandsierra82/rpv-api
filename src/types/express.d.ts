import type { AuthUser } from '../auth/authService.ts'
import type { RequestLog } from '../logging/requestLogger.ts'

declare global {
  namespace Express {
    interface Locals {
      /** Set by the auth middleware for every request. */
      currentUser: AuthUser | null
      /** Set by the request logger for every request. */
      requestLog: RequestLog
    }
  }
}

export {}
