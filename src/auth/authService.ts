import type { Request } from 'express'
import type { PrismaClient } from '../generated/prisma/client.ts'

export interface AuthUser {
  /** The `users` row id, or `sign-in-link:<id>` for a sign-in link guest. */
  id: string
  name: string
  email: string
  isAdmin: boolean
  /** Can view everything without being an admin (sign-in link guests). Admins always can. */
  readsEverything?: boolean
  /** The person this account belongs to; null when it isn't linked (or for a sign-in link). */
  personId: string | null
  /** Set for a sign-in link session: a guest who can view everything but change nothing. */
  signInLinkId?: string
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
  authenticate: (req: Request) => Promise<AuthUser | null>
  /** Only for providers where the API itself issues tokens (the mock). Null when the email isn't a user. */
  login?: (email: string) => Promise<LoginResult | null>
}

export function readBearerToken(req: Request): string | null {
  const header = req.headers.authorization
  if (!header) return null
  const [scheme, token] = header.split(' ')
  return scheme?.toLowerCase() === 'bearer' && token ? token : null
}

/** Loads an account from the `users` table. Called on every request, so removed users are out at once. */
export async function findAuthUser(
  prisma: PrismaClient,
  where: { id: string } | { email: string },
): Promise<AuthUser | null> {
  const user = await prisma.user.findUnique({
    where,
    include: { person: { select: { archivedAt: true } } },
  })
  // Without access, or with an archived person, an account can't sign in (same answer as not invited).
  if (!user || user.deactivatedAt || user.person?.archivedAt) return null
  return {
    id: user.id,
    name: user.name ?? user.email,
    email: user.email,
    isAdmin: user.isAdmin,
    personId: user.personId,
  }
}
