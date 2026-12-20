import { createHash, randomBytes } from 'node:crypto'
import { jwtVerify, SignJWT } from 'jose'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { readBearerToken, type AuthService, type AuthUser } from './authService.ts'

export const SIGN_IN_LINK_MINUTES = 30
/** The most people one link can be opened by. */
export const SIGN_IN_LINK_MAX_USES = 50
const ISSUER = 'rpv-sign-in-link'
const ALGORITHM = 'HS256'

export interface SignInLinkSession {
  token: string
  expiresAt: Date
}

export interface SignInLinkService {
  /**
   * Creates a link that expires in 30 minutes and can be opened `maxUses` times (default 1).
   * The token is returned once and never stored.
   */
  create: (input: {
    createdById: string
    recipientEmail?: string | null
    note?: string | null
    maxUses?: number
  }) => Promise<{ id: string; url: string }>
  /**
   * Opens a link: one use, one guest session. Null when the token is wrong, revoked, expired
   * or already opened `maxUses` times.
   */
  redeem: (token: string) => Promise<SignInLinkSession | null>
  /** The guest behind a session token, or null. */
  authenticate: (token: string) => Promise<AuthUser | null>
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex')

/** True while a link can still be used for a session: not revoked and not expired. */
const isLive = (link: { revokedAt: Date | null; expiresAt: Date }) =>
  link.revokedAt === null && link.expiresAt.getTime() > Date.now()

export function createSignInLinkService(
  prisma: PrismaClient,
  secret: string,
  frontendUrl: string,
): SignInLinkService {
  if (secret.length < 32) throw new Error('SIGN_IN_LINK_SECRET must be at least 32 characters.')
  const key = new TextEncoder().encode(secret)

  return {
    async create({ createdById, recipientEmail, note, maxUses = 1 }) {
      const token = randomBytes(32).toString('base64url')
      const link = await prisma.signInLink.create({
        data: {
          tokenHash: hash(token),
          createdById,
          recipientEmail: recipientEmail?.toLowerCase() ?? null,
          note: note ?? null,
          maxUses,
          expiresAt: new Date(Date.now() + SIGN_IN_LINK_MINUTES * 60_000),
        },
      })
      // The token goes in the fragment, which browsers never send to servers or proxies.
      return { id: link.id, url: `${frontendUrl.replace(/\/$/, '')}/sign-in-link#token=${token}` }
    },

    async redeem(token) {
      const link = await prisma.signInLink.findUnique({ where: { tokenHash: hash(token) } })
      if (!link || link.useCount >= link.maxUses || !isLive(link)) return null
      // One statement, so two people opening the last use at the same moment can't both get in.
      const { count } = await prisma.signInLink.updateMany({
        where: {
          id: link.id,
          useCount: { lt: link.maxUses },
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { useCount: { increment: 1 }, usedAt: new Date() },
      })
      if (count === 0) return null
      const sessionToken = await new SignJWT({})
        .setProtectedHeader({ alg: ALGORITHM })
        .setIssuer(ISSUER)
        .setSubject(link.id)
        .setIssuedAt()
        .setExpirationTime(link.expiresAt)
        .sign(key)
      return { token: sessionToken, expiresAt: link.expiresAt }
    },

    async authenticate(token) {
      let linkId: string | undefined
      try {
        const { payload } = await jwtVerify(token, key, { issuer: ISSUER, algorithms: [ALGORITHM] })
        linkId = payload.sub
      } catch {
        return null
      }
      if (!linkId) return null
      const link = await prisma.signInLink.findUnique({ where: { id: linkId } })
      if (!link || !isLive(link)) return null
      return {
        id: `sign-in-link:${link.id}`,
        name: 'Guest',
        email: link.recipientEmail ?? '',
        isAdmin: false,
        readsEverything: true,
        personId: null,
        signInLinkId: link.id,
      }
    },
  }
}

/** Accepts sign-in link session tokens as well as the provider's own tokens. */
export function withSignInLinks(provider: AuthService, links: SignInLinkService): AuthService {
  return {
    ...provider,
    async authenticate(req) {
      const token = readBearerToken(req)
      const guest = token ? await links.authenticate(token) : null
      return guest ?? provider.authenticate(req)
    },
  }
}
