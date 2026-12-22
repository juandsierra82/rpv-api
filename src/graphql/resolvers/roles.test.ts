import { describe, expect, it } from 'vitest'
import { expectGraphQLError, mockContext, mockPrisma, run } from '../../test/helpers.ts'
import { roleMutations, roleQueries } from './roles.ts'

describe('role queries', () => {
  it('roles are grouped by committee type, then in sortOrder', async () => {
    const prisma = mockPrisma()
    await run(roleQueries.roles, {}, {}, mockContext(prisma))
    expect(prisma.role.findMany).toHaveBeenCalledWith({
      orderBy: [{ committeeType: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    })
  })

  it('role finds by code', async () => {
    const prisma = mockPrisma()
    await run(roleQueries.role, {}, { code: 'BOARD_VP' }, mockContext(prisma))
    expect(prisma.role.findUnique).toHaveBeenCalledWith({ where: { code: 'BOARD_VP' } })
  })
})

describe('role mutations', () => {
  const input = {
    code: 'DISCIPLINARY_SECRETARY',
    name: 'Secretary',
    description: 'Keeps the records',
    committeeType: 'DISCIPLINARY',
  }

  it('createRole applies defaults for omitted options', async () => {
    const prisma = mockPrisma()
    await run(roleMutations.createRole, {}, { input }, mockContext(prisma))
    expect(prisma.role.create).toHaveBeenCalledWith({ data: { ...input, sortOrder: undefined } })
  })

  it.each([
    ['createRole', { input: { ...input, maxHolders: 0 } }, 'maxHolders must be at least 1.'],
    ['updateRole', { id: 'r1', input: { maxHolders: 0 } }, 'maxHolders must be at least 1.'],
    ['createRole', { input: { ...input, code: 'board-vp' } }, /not a valid role code/],
    ['updateRole', { id: 'r1', input: { code: '1ST' } }, /not a valid role code/],
  ] as const)('%s rejects bad input (%#)', async (mutation, args, message) => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(roleMutations[mutation], {}, args, mockContext(prisma)),
      'BAD_USER_INPUT',
      message,
    )
  })

  it('updateRole can remove the limit but not null required fields', async () => {
    const prisma = mockPrisma()
    await run(
      roleMutations.updateRole,
      {},
      { id: 'r1', input: { maxHolders: null } },
      mockContext(prisma),
    )
    expect(prisma.role.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: {
        code: undefined,
        name: undefined,
        description: undefined,
        committeeType: undefined,
        maxHolders: null,
        sortOrder: undefined,
      },
    })
    await expectGraphQLError(
      run(roleMutations.updateRole, {}, { id: 'r1', input: { name: null } }, mockContext(prisma)),
      'BAD_USER_INPUT',
      'name cannot be null.',
    )
  })

  it("updateRole can't move a held role to another committee type", async () => {
    const prisma = mockPrisma()
    prisma.committeeMember.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0)
    const args = { id: 'r1', input: { committeeType: 'BOARD' } }
    await expectGraphQLError(
      run(roleMutations.updateRole, {}, args, mockContext(prisma)),
      'CONFLICT',
    )
    expect(prisma.role.update).not.toHaveBeenCalled()
    await run(roleMutations.updateRole, {}, args, mockContext(prisma))
    expect(prisma.committeeMember.count).toHaveBeenCalledWith({ where: { roleId: 'r1' } })
    expect(prisma.role.update).toHaveBeenCalled()
  })

  it('deleteRole is a CONFLICT while the role has seats, past ones included', async () => {
    const prisma = mockPrisma()
    prisma.committeeMember.count.mockResolvedValueOnce(2).mockResolvedValueOnce(0)
    await expectGraphQLError(
      run(roleMutations.deleteRole, {}, { id: 'r1' }, mockContext(prisma)),
      'CONFLICT',
    )
    expect(prisma.role.delete).not.toHaveBeenCalled()
    await run(roleMutations.deleteRole, {}, { id: 'r1' }, mockContext(prisma))
    expect(prisma.committeeMember.count).toHaveBeenCalledWith({ where: { roleId: 'r1' } })
    expect(prisma.role.delete).toHaveBeenCalledWith({ where: { id: 'r1' } })
  })
})
