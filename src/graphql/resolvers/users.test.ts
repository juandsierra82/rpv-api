import { describe, expect, it } from 'vitest'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  prismaError,
  run,
} from '../../test/helpers.ts'
import { User, userMutations, userQueries } from './users.ts'

describe('user queries', () => {
  it('users lists accounts by email', async () => {
    const prisma = mockPrisma()
    prisma.user.findMany.mockResolvedValue([{ id: 'u1' }])
    await expect(run(userQueries.users, {}, {}, mockContext(prisma))).resolves.toEqual([
      { id: 'u1' },
    ])
    expect(prisma.user.findMany).toHaveBeenCalledWith({ orderBy: { email: 'asc' } })
  })

  it('user finds one by id', async () => {
    const prisma = mockPrisma()
    prisma.user.findUnique.mockResolvedValue(null)
    await expect(run(userQueries.user, {}, { id: 'u1' }, mockContext(prisma))).resolves.toBeNull()
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { id: 'u1' } })
  })
})

describe('user mutations', () => {
  it('createUser leaves isAdmin to its default when not given', async () => {
    const prisma = mockPrisma()
    prisma.user.create.mockResolvedValue({ id: 'u1' })
    const input = { email: 'jane@example.com', name: 'Jane', isAdmin: null, personId: 'p1' }
    await run(userMutations.createUser, {}, { input }, mockContext(prisma))
    expect(prisma.user.create).toHaveBeenCalledWith({
      data: { email: 'jane@example.com', name: 'Jane', isAdmin: undefined, personId: 'p1' },
    })
  })

  it('updateUser changes only what is sent and lets optional fields be cleared', async () => {
    const prisma = mockPrisma()
    prisma.user.update.mockResolvedValue({ id: 'u1' })
    await run(
      userMutations.updateUser,
      {},
      { id: 'u1', input: { name: null, personId: null } },
      mockContext(prisma),
    )
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { email: undefined, name: null, isAdmin: undefined, personId: null },
    })
  })

  it.each(['email', 'isAdmin'])('updateUser rejects a null %s', async (field) => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        userMutations.updateUser,
        {},
        { id: 'u1', input: { [field]: null } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
      `${field} cannot be null.`,
    )
    expect(prisma.user.update).not.toHaveBeenCalled()
  })

  it('deleteUser deletes by id', async () => {
    const prisma = mockPrisma()
    prisma.user.delete.mockResolvedValue({ id: 'u1' })
    await run(userMutations.deleteUser, {}, { id: 'u1' }, mockContext(prisma))
    expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'u1' } })
  })

  it('deleteUser is a CONFLICT for an account that wrote notes, and passes other errors on', async () => {
    const prisma = mockPrisma()
    prisma.user.delete.mockRejectedValueOnce(prismaError('P2003'))
    await expectGraphQLError(
      run(userMutations.deleteUser, {}, { id: 'u1' }, mockContext(prisma)),
      'CONFLICT',
      /wrote notes/,
    )
    const missing = prismaError('P2025')
    prisma.user.delete.mockRejectedValueOnce(missing)
    await expect(run(userMutations.deleteUser, {}, { id: 'u1' }, mockContext(prisma))).rejects.toBe(
      missing,
    )
  })
})

describe('User.person', () => {
  it('is null without a linked person', async () => {
    const prisma = mockPrisma()
    await expect(run(User.person, { personId: null }, {}, mockContext(prisma))).resolves.toBeNull()
    expect(prisma.person.findUnique).not.toHaveBeenCalled()
  })

  it('loads the linked person', async () => {
    const prisma = mockPrisma()
    prisma.person.findUnique.mockResolvedValue({ id: 'p1' })
    await expect(run(User.person, { personId: 'p1' }, {}, mockContext(prisma))).resolves.toEqual({
      id: 'p1',
    })
    expect(prisma.person.findUnique).toHaveBeenCalledWith({ where: { id: 'p1' } })
  })
})
