import type { AuthUser } from '../auth/authService.ts'

declare global {
  namespace Express {
    interface Locals {
      /** Set by the auth middleware for every request. */
      currentUser: AuthUser | null
    }
  }
}

export {}
