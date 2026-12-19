import type { Request } from 'express'

/**
 * Authentication service: the one place that decides who is making a request.
 *
 * The rest of the app (Express routes, GraphQL context) depends only on the
 * `AuthService` interface, never on how authentication works. Authorization will
 * eventually come from an external OAuth provider; when it does, write an
 * implementation that verifies the provider's token (e.g. the Authorization
 * header or a session cookie) and maps it to a row in the `users` table, then
 * pass it to `createApp()` instead of `mockAuthService`.
 */

export interface AuthUser {
  id: string
  name: string
  email: string
  isAdmin: boolean
}

export interface AuthService {
  /** Resolve the user making this request, or null for an anonymous request. */
  authenticate(req: Request): Promise<AuthUser | null>
}

/** Same placeholder user as the frontend's mock login (rpv-frontend src/services/authService.ts). */
export const MOCK_USER: AuthUser = {
  id: 'mock-user',
  name: 'Royal Palm Resident',
  email: 'resident@example.com',
  isAdmin: true,
}

/**
 * Placeholder until OAuth is connected: every request is treated as MOCK_USER.
 * isAdmin is reported but not enforced anywhere yet.
 */
export const mockAuthService: AuthService = {
  authenticate: () => Promise.resolve(MOCK_USER),
}
