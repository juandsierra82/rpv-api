import { describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../../auth/authService.ts'
import { denyAll, expectGraphQLError, mockContext, mockPrisma, run } from '../../test/helpers.ts'
import { CurrentUser, SignInLink, authMutations, authQueries } from './auth.ts'

const user: AuthUser = {
  id: 'u1',
  name: 'Jane',
  email: 'jane@example.com',
  isAdmin: false,
  personId: 'p1',
}

describe('me', () => {
  it('returns the current user, or null when anonymous', async () => {
    const prisma = mockPrisma()
    await expect(
      run(authQueries.me, {}, {}, mockContext(prisma, { currentUser: user })),
    ).resolves.toBe(user)
    await expect(run(authQueries.me, {}, {}, mockContext(prisma))).resolves.toBeNull()
  })
})

describe('login', () => {
  it('is FORBIDDEN when the auth service does not issue tokens', async () => {
    const context = mockContext(mockPrisma(), { authService: { authenticate: vi.fn() } })
    await expectGraphQLError(
      run(authMutations.login, {}, { email: 'jane@example.com' }, context),
      'FORBIDDEN',
    )
  })

  it.each(['', 'jane', 'jane@', '@example.com', 'ja ne@example.com'])(
    'rejects the email "%s"',
    async (email) => {
      const login = vi.fn()
      const context = mockContext(mockPrisma(), { authService: { authenticate: vi.fn(), login } })
      await expectGraphQLError(run(authMutations.login, {}, { email }, context), 'BAD_USER_INPUT')
      expect(login).not.toHaveBeenCalled()
    },
  )

  it("returns the auth service's login result", async () => {
    const result = { token: 't', expiresAt: new Date(), user }
    const login = vi.fn().mockResolvedValue(result)
    const context = mockContext(mockPrisma(), { authService: { authenticate: vi.fn(), login } })
    await expect(
      run(authMutations.login, {}, { email: 'jane@example.com' }, context),
    ).resolves.toBe(result)
    expect(login).toHaveBeenCalledWith('jane@example.com')
  })
})

describe('login with unknown emails', () => {
  it('is UNAUTHENTICATED when the email has no account', async () => {
    const login = vi.fn().mockResolvedValue(null)
    const context = mockContext(mockPrisma(), { authService: { authenticate: vi.fn(), login } })
    await expectGraphQLError(
      run(authMutations.login, {}, { email: 'stranger@example.com' }, context),
      'UNAUTHENTICATED',
      /no account/,
    )
  })
})

describe('CurrentUser', () => {
  it('readsEverything is true for admins and sign-in link guests', async () => {
    const context = mockContext(mockPrisma())
    await expect(run(CurrentUser.readsEverything, user, {}, context)).resolves.toBe(false)
    await expect(
      run(CurrentUser.readsEverything, { ...user, isAdmin: true }, {}, context),
    ).resolves.toBe(true)
    await expect(
      run(CurrentUser.readsEverything, { ...user, readsEverything: true }, {}, context),
    ).resolves.toBe(true)
  })

  it('signedInWithLink is true only for sign-in link sessions', async () => {
    const context = mockContext(mockPrisma())
    await expect(run(CurrentUser.signedInWithLink, user, {}, context)).resolves.toBe(false)
    await expect(
      run(CurrentUser.signedInWithLink, { ...user, signInLinkId: 'l1' }, {}, context),
    ).resolves.toBe(true)
  })
})

describe('sign-in links', () => {
  const admin: AuthUser = { ...user, id: 'admin', isAdmin: true }

  it('signInLinks lists the newest first, for admin accounts only', async () => {
    const prisma = mockPrisma()
    await run(authQueries.signInLinks, {}, {}, mockContext(prisma))
    expect(prisma.signInLink.findMany).toHaveBeenCalledWith({
      orderBy: { createdAt: 'desc' },
      take: 100,
    })
    await expectGraphQLError(
      run(authQueries.signInLinks, {}, {}, mockContext(prisma, { access: denyAll() })),
      'FORBIDDEN',
    )
  })

  it('createSignInLink records who made it and returns the url once', async () => {
    const prisma = mockPrisma()
    const stored = { id: 'l1' }
    prisma.signInLink.findUniqueOrThrow.mockResolvedValue(stored)
    const context = mockContext(prisma, { currentUser: admin })
    vi.mocked(context.signInLinks.create).mockResolvedValue({
      id: 'l1',
      url: 'http://x/sign-in-link#token=t',
    })
    await expect(
      run(
        authMutations.createSignInLink,
        {},
        { input: { recipientEmail: 'guest@example.com', note: 'audit', maxUses: 4 } },
        context,
      ),
    ).resolves.toEqual({ url: 'http://x/sign-in-link#token=t', link: stored })
    expect(context.signInLinks.create).toHaveBeenCalledWith({
      createdById: 'admin',
      recipientEmail: 'guest@example.com',
      note: 'audit',
      maxUses: 4,
    })
  })

  it('createSignInLink rejects a bad recipient email, maxUses outside 1 to 50, and non-admins', async () => {
    const context = mockContext(mockPrisma(), { currentUser: admin })
    await expectGraphQLError(
      run(authMutations.createSignInLink, {}, { input: { recipientEmail: 'nope' } }, context),
      'BAD_USER_INPUT',
    )
    for (const maxUses of [0, 51, 1.5]) {
      await expectGraphQLError(
        run(authMutations.createSignInLink, {}, { input: { maxUses } }, context),
        'BAD_USER_INPUT',
      )
    }
    await expectGraphQLError(
      run(
        authMutations.createSignInLink,
        {},
        { input: {} },
        mockContext(mockPrisma(), { currentUser: user, access: denyAll() }),
      ),
      'FORBIDDEN',
    )
    expect(context.signInLinks.create).not.toHaveBeenCalled()
  })

  it('redeemSignInLink returns the session, or UNAUTHENTICATED for a bad link', async () => {
    const context = mockContext(mockPrisma())
    const session = { token: 'session', expiresAt: new Date() }
    vi.mocked(context.signInLinks.redeem).mockResolvedValueOnce(session).mockResolvedValueOnce(null)
    await expect(run(authMutations.redeemSignInLink, {}, { token: 't' }, context)).resolves.toBe(
      session,
    )
    await expectGraphQLError(
      run(authMutations.redeemSignInLink, {}, { token: 't' }, context),
      'UNAUTHENTICATED',
      /not valid/,
    )
  })

  it('revokeSignInLink sets revokedAt', async () => {
    const prisma = mockPrisma()
    await run(authMutations.revokeSignInLink, {}, { id: 'l1' }, mockContext(prisma))
    expect(prisma.signInLink.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { revokedAt: expect.any(Date) as unknown },
    })
  })

  it('SignInLink.isActive and createdBy', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    const link = {
      createdById: 'admin',
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    }
    await expect(run(SignInLink.isActive, link, {}, context)).resolves.toBe(true)
    await expect(
      run(SignInLink.isActive, { ...link, revokedAt: new Date() }, {}, context),
    ).resolves.toBe(false)
    await expect(
      run(SignInLink.isActive, { ...link, expiresAt: new Date(Date.now() - 1) }, {}, context),
    ).resolves.toBe(false)
    await run(SignInLink.createdBy, link, {}, context)
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { id: 'admin' } })
    await expect(
      run(SignInLink.createdBy, { ...link, createdById: null }, {}, context),
    ).resolves.toBeNull()
  })
})
