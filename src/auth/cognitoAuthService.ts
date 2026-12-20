import { CognitoJwtVerifier } from 'aws-jwt-verify'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { findAuthUser, readBearerToken, type AuthService } from './authService.ts'

export interface CognitoSettings {
  userPoolId: string
  clientId: string
  /** The sign-in domain, e.g. royalpalmvillas.auth.us-east-1.amazoncognito.com */
  domain: string
}

/**
 * Accepts Cognito access tokens (from Google or email + password sign-in on Cognito's own pages).
 * Passwords never reach this API. A Cognito identity is linked to a `users` row by verified email
 * the first time it is seen (`user_identities`), so only emails in `users` get in. No `login`:
 * the frontend signs in with Cognito directly.
 */
export function createCognitoAuthService(
  prisma: PrismaClient,
  { userPoolId, clientId, domain }: CognitoSettings,
): AuthService {
  const verifier = CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: 'access' })

  return {
    async authenticate(req) {
      const token = readBearerToken(req)
      if (!token) return null
      let sub: string
      try {
        sub = (await verifier.verify(token)).sub
      } catch {
        return null
      }

      const identity = await prisma.userIdentity.findUnique({ where: { sub } })
      if (identity) return findAuthUser(prisma, { id: identity.userId })

      const email = await verifiedEmail(domain, token)
      if (!email) return null
      const user = await findAuthUser(prisma, { email })
      if (!user) return null
      await prisma.userIdentity.upsert({
        where: { sub },
        create: { sub, userId: user.id },
        update: {},
      })
      return user
    },
  }
}

/** Asks Cognito who the token belongs to. Access tokens don't carry the email themselves. */
async function verifiedEmail(domain: string, accessToken: string): Promise<string | null> {
  const response = await fetch(`https://${domain}/oauth2/userInfo`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) return null
  const info = (await response.json()) as { email?: string; email_verified?: string | boolean }
  const verified = info.email_verified === true || info.email_verified === 'true'
  return verified && info.email ? info.email.toLowerCase() : null
}
