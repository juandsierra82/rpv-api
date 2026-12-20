import type { Request } from 'express'

export interface AuthUser {
  id: string
  name: string
  email: string
  isAdmin: boolean
}

export interface LoginResult {
  token: string
  expiresAt: Date
  user: AuthUser
}

/**
 * The rest of the app depends only on this interface. A Cognito implementation will verify
 * Cognito's JWTs in `authenticate` and leave `login` out, because the frontend signs in with
 * Cognito directly.
 */
export interface AuthService {
  /** The user making this request, or null when there is no valid Bearer token. */
  authenticate(req: Request): Promise<AuthUser | null>
  /** Only for providers where the API itself issues tokens (the mock). */
  login?(email: string): Promise<LoginResult>
}

export function readBearerToken(req: Request): string | null {
  const header = req.headers.authorization
  if (!header) return null
  const [scheme, token] = header.split(' ')
  return scheme?.toLowerCase() === 'bearer' && token ? token : null
}
