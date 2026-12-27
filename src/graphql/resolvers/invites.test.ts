import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CognitoAdmin } from '../../auth/cognitoAdmin.ts'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  prismaError,
  run,
} from '../../test/helpers.ts'
import { accessFields, accessOf, inviteMutations } from './invites.ts'

const NOW = new Date('2027-03-15T15:30:00.000Z')
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000)
const admin = {
  id: 'u-admin',
  name: 'Admin',
  email: 'admin@example.com',
  isAdmin: true,
  personId: null,
}
const account = (fields: object = {}) => ({
  id: 'u1',
  email: 'ana@example.com',
  isAdmin: false,
  inviteSentAt: daysAgo(1),
  identities: [],
  ...fields,
})
const person = (fields: object = {}) => ({
  id: 'p1',
  name: 'Ana Ruiz',
  email: ' Ana@Example.com ',
  archivedAt: null,
  user: null,
  ...fields,
})

function cognito() {
  const fn = () => vi.fn<(email: string) => Promise<void>>()
  return { invite: fn(), resend: fn(), remove: fn() } satisfies CognitoAdmin
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('accessOf', () => {
  it.each([
    ['no account', null, 'NOT_INVITED'],
    ['invited yesterday', account(), 'INVITED'],
    ['added by hand, never signed in', account({ inviteSentAt: null }), 'INVITED'],
    ['invited 8 days ago', account({ inviteSentAt: daysAgo(8) }), 'EXPIRED'],
    ['signed in', account({ inviteSentAt: daysAgo(30), identities: [{ id: 'i1' }] }), 'ACTIVE'],
  ])('%s → %s', (_name, user, status) => {
    expect(accessOf(user as never, NOW.getTime()).status).toBe(status)
  })

  it('the invite expires 7 days after it was sent; no expiry once signed in', () => {
    expect(accessOf(account() as never, NOW.getTime())).toEqual({
      status: 'INVITED',
      email: 'ana@example.com',
      isAdmin: false,
      invitedAt: daysAgo(1),
      inviteExpiresAt: new Date(daysAgo(1).getTime() + 7 * 24 * 60 * 60 * 1000),
    })
    expect(
      accessOf(account({ identities: [{ id: 'i1' }] }) as never, NOW.getTime()).inviteExpiresAt,
    ).toBeNull()
  })
})

describe('Person.access', () => {
  it('is for admins only, loaded through the person (batched)', async () => {
    const prisma = mockPrisma()
    const user = mockRelation(prisma.person, 'user', account())
    await expect(
      run(accessFields.access, { id: 'p1' }, {}, mockContext(prisma)),
    ).resolves.toBeNull()
    expect(user).not.toHaveBeenCalled()
    await expect(
      run(accessFields.access, { id: 'p1' }, {}, mockContext(prisma, { currentUser: admin })),
    ).resolves.toMatchObject({ status: 'INVITED' })
    expect(user).toHaveBeenCalledWith({
      include: { identities: { select: { id: true }, take: 1 } },
    })
  })
})

describe('invitePerson', () => {
  it('creates the account and sends the Cognito invitation, in one transaction', async () => {
    const prisma = mockPrisma()
    const cognitoAdmin = cognito()
    prisma.person.findUnique.mockResolvedValue(person())
    prisma.user.findUnique.mockResolvedValue(null)
    await run(
      inviteMutations.invitePerson,
      {},
      { personId: 'p1', isAdmin: true },
      mockContext(prisma, { cognitoAdmin }),
    )
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prisma.user.create).toHaveBeenCalledWith({
      data: {
        email: 'ana@example.com',
        name: 'Ana Ruiz',
        personId: 'p1',
        isAdmin: true,
        inviteSentAt: NOW,
      },
    })
    expect(cognitoAdmin.invite).toHaveBeenCalledWith('ana@example.com')
  })

  it('works without Cognito (mock sign-in): only the account', async () => {
    const prisma = mockPrisma()
    prisma.person.findUnique.mockResolvedValue(person())
    prisma.user.findUnique.mockResolvedValue(null)
    await run(
      inviteMutations.invitePerson,
      {},
      { personId: 'p1', isAdmin: false },
      mockContext(prisma),
    )
    expect(prisma.user.create).toHaveBeenCalledOnce()
  })

  it.each([
    ['an unknown person', null, null, 'BAD_USER_INPUT'],
    ['an archived person', person({ archivedAt: daysAgo(3) }), null, 'BAD_USER_INPUT'],
    ['a person without an email', person({ email: '  ' }), null, 'BAD_USER_INPUT'],
    ['a person with an account', person({ user: account() }), null, 'CONFLICT'],
    ['an email used by another account', person(), { id: 'u9' }, 'CONFLICT'],
  ])('refuses %s', async (_name, found, emailTaken, code) => {
    const prisma = mockPrisma()
    const cognitoAdmin = cognito()
    prisma.person.findUnique.mockResolvedValue(found)
    prisma.user.findUnique.mockResolvedValue(emailTaken)
    await expectGraphQLError(
      run(
        inviteMutations.invitePerson,
        {},
        { personId: 'p1', isAdmin: false },
        mockContext(prisma, { cognitoAdmin }),
      ),
      code,
    )
    expect(prisma.user.create).not.toHaveBeenCalled()
    expect(cognitoAdmin.invite).not.toHaveBeenCalled()
  })

  it('a Cognito failure fails the invite (the transaction rolls the account back)', async () => {
    const prisma = mockPrisma()
    const cognitoAdmin = cognito()
    cognitoAdmin.invite.mockRejectedValue(new Error('Cognito down'))
    prisma.person.findUnique.mockResolvedValue(person())
    prisma.user.findUnique.mockResolvedValue(null)
    await expect(
      run(
        inviteMutations.invitePerson,
        {},
        { personId: 'p1', isAdmin: false },
        mockContext(prisma, { cognitoAdmin }),
      ),
    ).rejects.toThrow('Cognito down')
  })
})

describe('resendInvite', () => {
  it('sends a new invitation and restarts the 7 days', async () => {
    const prisma = mockPrisma()
    const cognitoAdmin = cognito()
    prisma.person.findUnique.mockResolvedValue(
      person({ user: account({ inviteSentAt: daysAgo(9) }) }),
    )
    await run(
      inviteMutations.resendInvite,
      {},
      { personId: 'p1' },
      mockContext(prisma, { cognitoAdmin }),
    )
    expect(cognitoAdmin.resend).toHaveBeenCalledWith('ana@example.com')
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { inviteSentAt: NOW },
    })
  })

  it.each([
    ['an unknown person', null, 'BAD_USER_INPUT'],
    ['a person without an account', person(), 'CONFLICT'],
    [
      'a person who has signed in',
      person({ user: account({ identities: [{ id: 'i1' }] }) }),
      'CONFLICT',
    ],
  ])('refuses %s', async (_name, found, code) => {
    const prisma = mockPrisma()
    prisma.person.findUnique.mockResolvedValue(found)
    await expectGraphQLError(
      run(inviteMutations.resendInvite, {}, { personId: 'p1' }, mockContext(prisma)),
      code,
    )
    expect(prisma.user.update).not.toHaveBeenCalled()
  })
})

describe('removeAccess', () => {
  it('deletes the account and the Cognito user', async () => {
    const prisma = mockPrisma()
    const cognitoAdmin = cognito()
    prisma.person.findUnique.mockResolvedValue(person({ user: account() }))
    await run(
      inviteMutations.removeAccess,
      {},
      { personId: 'p1' },
      mockContext(prisma, { cognitoAdmin, currentUser: admin }),
    )
    expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'u1' } })
    expect(cognitoAdmin.remove).toHaveBeenCalledWith('ana@example.com')
  })

  it('keeps the Cognito user when the account wrote notes', async () => {
    const prisma = mockPrisma()
    const cognitoAdmin = cognito()
    prisma.person.findUnique.mockResolvedValue(person({ user: account() }))
    prisma.user.delete.mockRejectedValue(prismaError('P2003'))
    await expectGraphQLError(
      run(
        inviteMutations.removeAccess,
        {},
        { personId: 'p1' },
        mockContext(prisma, { cognitoAdmin, currentUser: admin }),
      ),
      'CONFLICT',
      /wrote notes/,
    )
    expect(cognitoAdmin.remove).not.toHaveBeenCalled()
  })

  it.each([
    ['an unknown person', null, 'BAD_USER_INPUT'],
    ['a person without an account', person(), 'CONFLICT'],
    ["the caller's own account", person({ user: account({ id: 'u-admin' }) }), 'CONFLICT'],
  ])('refuses %s', async (_name, found, code) => {
    const prisma = mockPrisma()
    prisma.person.findUnique.mockResolvedValue(found)
    await expectGraphQLError(
      run(
        inviteMutations.removeAccess,
        {},
        { personId: 'p1' },
        mockContext(prisma, { currentUser: admin }),
      ),
      code,
    )
    expect(prisma.user.delete).not.toHaveBeenCalled()
  })
})
