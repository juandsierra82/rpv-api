import { jwtVerify, SignJWT } from 'jose'
import { readBearerToken, type AuthService, type AuthUser } from './authService.ts'

export const MOCK_USER: AuthUser = {
  id: 'mock-user',
  name: 'Juan D Sierra',
  email: 'baolwen@gmail.com',
  isAdmin: true,
}

const ISSUER = 'rpv-api-mock'
const ALGORITHM = 'HS256'

/** Local development only: any email logs in as MOCK_USER and gets a signed, expiring JWT. */
export function createMockAuthService(secret: string, ttlSeconds: number): AuthService {
  if (secret.length < 32) {
    throw new Error('MOCK_AUTH_SECRET must be at least 32 characters.')
  }
  const key = new TextEncoder().encode(secret)

  return {
    async authenticate(req) {
      const token = readBearerToken(req)
      if (!token) return null
      try {
        const { payload } = await jwtVerify(token, key, {
          issuer: ISSUER,
          algorithms: [ALGORITHM],
        })
        return payload.sub === MOCK_USER.id ? MOCK_USER : null
      } catch {
        return null
      }
    },

    async login() {
      const expiresAt = new Date(Date.now() + ttlSeconds * 1000)
      const token = await new SignJWT({
        email: MOCK_USER.email,
        name: MOCK_USER.name,
        isAdmin: MOCK_USER.isAdmin,
      })
        .setProtectedHeader({ alg: ALGORITHM })
        .setIssuer(ISSUER)
        .setSubject(MOCK_USER.id)
        .setIssuedAt()
        .setExpirationTime(expiresAt)
        .sign(key)
      return { token, expiresAt, user: MOCK_USER }
    },
  }
}
