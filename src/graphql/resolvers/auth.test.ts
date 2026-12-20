import { describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../../auth/authService.ts'
import { expectGraphQLError, mockContext, mockPrisma, run } from '../../test/helpers.ts'
import { authMutations, authQueries } from './auth.ts'

const user: AuthUser = { id: 'u1', name: 'Jane', email: 'jane@example.com', isAdmin: false }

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
