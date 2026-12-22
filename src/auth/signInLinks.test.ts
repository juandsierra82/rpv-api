import { createHash } from 'node:crypto'
import type { Request } from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { mockPrisma } from '../test/helpers.ts'
import { SIGN_IN_LINK_MINUTES, createSignInLinkService, withSignInLinks } from './signInLinks.ts'
import type { AuthService } from './authService.ts'

const SECRET = 'z'.repeat(40)
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000)

function setup() {
  const prisma = mockPrisma()
  const service = createSignInLinkService(
    prisma as unknown as PrismaClient,
    SECRET,
    'http://localhost:5173/',
  )
  return { prisma, service }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('sign-in link service', () => {
  it('rejects a short secret', () => {
    expect(() =>
      createSignInLinkService(mockPrisma() as unknown as PrismaClient, 'short', 'http://x'),
    ).toThrow(/SIGN_IN_LINK_SECRET must be at least 32 characters/)
  })

  it('create stores only the hash, expires in 30 minutes, and puts the token in the fragment', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'))
    const { prisma, service } = setup()
    prisma.signInLink.create.mockResolvedValue({ id: 'l1' })
    const { id, url } = await service.create({
      createdById: 'admin',
      recipientEmail: 'Guest@Example.com',
      note: 'audit',
    })
    const token = url.split('#token=')[1] ?? ''
    expect(id).toBe('l1')
    expect(url).toMatch(/^http:\/\/localhost:5173\/sign-in-link#token=[\w-]{43}$/)
    expect(prisma.signInLink.create).toHaveBeenCalledWith({
      data: {
        tokenHash: sha256(token),
        createdById: 'admin',
        recipientEmail: 'guest@example.com',
        note: 'audit',
        maxUses: 1,
        expiresAt: new Date('2027-01-01T12:30:00Z'),
      },
    })
    expect(SIGN_IN_LINK_MINUTES).toBe(30)

    await service.create({ createdById: 'admin', maxUses: 5 })
    expect(prisma.signInLink.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ maxUses: 5, recipientEmail: null, note: null }) as unknown,
    })
  })

  it('redeem uses up one use in a single update and returns a session that ends with the link', async () => {
    const { prisma, service } = setup()
    const link = { id: 'l1', useCount: 1, maxUses: 3, revokedAt: null, expiresAt: inMinutes(20) }
    prisma.signInLink.findUnique.mockResolvedValue(link)
    prisma.signInLink.updateMany.mockResolvedValue({ count: 1 })
    const session = await service.redeem('the-token')
    expect(prisma.signInLink.findUnique).toHaveBeenCalledWith({
      where: { tokenHash: sha256('the-token') },
    })
    expect(prisma.signInLink.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'l1',
        useCount: { lt: 3 },
        revokedAt: null,
        expiresAt: { gt: expect.any(Date) as unknown },
      },
      data: { useCount: { increment: 1 }, usedAt: expect.any(Date) as unknown },
    })
    expect(session?.expiresAt).toBe(link.expiresAt)

    prisma.signInLink.updateMany.mockResolvedValue({ count: 0 })
    await expect(service.redeem('the-token')).resolves.toBeNull()
  })

  it.each([
    ['unknown', null],
    ['used up', { id: 'l1', useCount: 2, maxUses: 2, revokedAt: null, expiresAt: inMinutes(20) }],
    [
      'revoked',
      { id: 'l1', useCount: 0, maxUses: 1, revokedAt: new Date(), expiresAt: inMinutes(20) },
    ],
    ['expired', { id: 'l1', useCount: 0, maxUses: 1, revokedAt: null, expiresAt: inMinutes(-1) }],
  ])('redeem refuses a %s link', async (_case, link) => {
    const { prisma, service } = setup()
    prisma.signInLink.findUnique.mockResolvedValue(link)
    await expect(service.redeem('t')).resolves.toBeNull()
    expect(prisma.signInLink.updateMany).not.toHaveBeenCalled()
  })

  it('a session is a view-only guest (not an admin) until the link is revoked or expires', async () => {
    const { prisma, service } = setup()
    const link = {
      id: 'l1',
      useCount: 0,
      maxUses: 1,
      revokedAt: null,
      expiresAt: inMinutes(20),
      recipientEmail: 'guest@example.com',
    }
    prisma.signInLink.findUnique.mockResolvedValue(link)
    prisma.signInLink.updateMany.mockResolvedValue({ count: 1 })
    const session = await service.redeem('t')
    const token = session?.token ?? ''

    await expect(service.authenticate(token)).resolves.toEqual({
      id: 'sign-in-link:l1',
      name: 'Guest',
      email: 'guest@example.com',
      isAdmin: false,
      readsEverything: true,
      personId: null,
      signInLinkId: 'l1',
    })
    expect(prisma.signInLink.findUnique).toHaveBeenLastCalledWith({ where: { id: 'l1' } })

    prisma.signInLink.findUnique.mockResolvedValue({ ...link, revokedAt: new Date() })
    await expect(service.authenticate(token)).resolves.toBeNull()
    await expect(service.authenticate('not-a-jwt')).resolves.toBeNull()
  })
})

describe('withSignInLinks', () => {
  const request = (token?: string) =>
    ({ headers: token ? { authorization: `Bearer ${token}` } : {} }) as unknown as Request
  const linkUser = {
    id: 'sign-in-link:l1',
    name: 'Guest',
    email: '',
    isAdmin: false,
    readsEverything: true,
    personId: null,
    signInLinkId: 'l1',
  }
  const providerUser = { id: 'u1', name: 'Jane', email: 'j@x.com', isAdmin: false, personId: null }

  it('uses a sign-in link session first, then the normal provider, and keeps login', async () => {
    const provider: AuthService = {
      authenticate: vi.fn().mockResolvedValue(providerUser),
      login: vi.fn(),
    }
    const links = {
      create: vi.fn(),
      redeem: vi.fn(),
      authenticate: vi.fn().mockResolvedValueOnce(linkUser).mockResolvedValueOnce(null),
    }
    const combined = withSignInLinks(provider, links)
    await expect(combined.authenticate(request('link-token'))).resolves.toBe(linkUser)
    expect(provider.authenticate).not.toHaveBeenCalled()
    await expect(combined.authenticate(request('normal-token'))).resolves.toBe(providerUser)
    await expect(combined.authenticate(request())).resolves.toBe(providerUser)
    expect(links.authenticate).toHaveBeenCalledTimes(2)
    expect(combined.login).toBe(provider.login)
  })
})
