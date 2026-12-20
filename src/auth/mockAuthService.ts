import { jwtVerify, SignJWT } from 'jose'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { findAuthUser, readBearerToken, type AuthService } from './authService.ts'

const ISSUER = 'rpv-api-mock'
const ALGORITHM = 'HS256'

/**
 * Local development only: `login(email)` signs in any account in the `users` table, without a
 * password, and returns a signed, expiring JWT. Emails that aren't users can't log in.
 */
export function createMockAuthService(
  prisma: PrismaClient,
  secret: string,
  ttlSeconds: number,
): AuthService {
  if (secret.length < 32) {
    throw new Error('MOCK_AUTH_SECRET must be at least 32 characters.')
  }
  const key = new TextEncoder().encode(secret)

  return {
    async authenticate(req) {
      const token = readBearerToken(req)
      if (!token) return null
      let subject: string | undefined
      try {
        const { payload } = await jwtVerify(token, key, { issuer: ISSUER, algorithms: [ALGORITHM] })
        subject = payload.sub
      } catch {
        return null
      }
      return subject ? findAuthUser(prisma, { id: subject }) : null
    },

    async login(email) {
      const user = await findAuthUser(prisma, { email: email.toLowerCase() })
      if (!user) return null
      const expiresAt = new Date(Date.now() + ttlSeconds * 1000)
      const token = await new SignJWT({})
        .setProtectedHeader({ alg: ALGORITHM })
        .setIssuer(ISSUER)
        .setSubject(user.id)
        .setIssuedAt()
        .setExpirationTime(expiresAt)
        .sign(key)
      return { token, expiresAt, user }
    },
  }
}
