import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
} from '../../test/helpers.ts'
import {
  Role,
  RoleAssignment,
  currentWhere,
  personRoleFields,
  roleMutations,
  roleQueries,
} from './roles.ts'

const today = new Date('2027-03-15T00:00:00.000Z')
const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const servingToday = {
  AND: [
    { OR: [{ serviceStart: null }, { serviceStart: { lte: today } }] },
    { OR: [{ serviceEnd: null }, { serviceEnd: { gte: today } }] },
  ],
}
const president = {
  id: 'r-pres',
  code: 'BOARD_PRESIDENT',
  name: 'President',
  isBoard: true,
  maxHolders: 1,
}
const supervisor = {
  id: 'r-sup',
  code: 'BUILDING_SUPERVISOR',
  name: 'Building Supervisor',
  isBoard: false,
  maxHolders: null,
}
const associate = { ...president, id: 'r-assoc', name: 'Associate', maxHolders: null }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-03-15T15:30:00.000Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('currentWhere', () => {
  it('matches assignments whose service includes today, open ends allowed', () => {
    expect(currentWhere()).toEqual(servingToday)
  })
})

describe('role queries', () => {
  it('roles are in sortOrder', async () => {
    const prisma = mockPrisma()
    await run(roleQueries.roles, {}, {}, mockContext(prisma))
    expect(prisma.role.findMany).toHaveBeenCalledWith({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    })
  })

  it('role finds by code', async () => {
    const prisma = mockPrisma()
    await run(roleQueries.role, {}, { code: 'BOARD_VP' }, mockContext(prisma))
    expect(prisma.role.findUnique).toHaveBeenCalledWith({ where: { code: 'BOARD_VP' } })
  })
})

describe('role mutations', () => {
  it('createRole applies defaults for omitted options', async () => {
    const prisma = mockPrisma()
    const input = { code: 'COMMITTEE', name: 'Committee', description: 'A committee' }
    await run(roleMutations.createRole, {}, { input }, mockContext(prisma))
    expect(prisma.role.create).toHaveBeenCalledWith({
      data: { ...input, isBoard: undefined, sortOrder: undefined },
    })
  })

  it.each([
    ['createRole', { input: { code: 'X', name: 'X', description: 'X', maxHolders: 0 } }],
    ['updateRole', { id: 'r1', input: { maxHolders: 0 } }],
  ] as const)('%s rejects maxHolders below 1', async (mutation, args) => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(roleMutations[mutation], {}, args, mockContext(prisma)),
      'BAD_USER_INPUT',
      'maxHolders must be at least 1.',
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
        isBoard: undefined,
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

  it('deleteRole is a CONFLICT while the role has assignments', async () => {
    const prisma = mockPrisma()
    prisma.personRole.count.mockResolvedValueOnce(2).mockResolvedValueOnce(0)
    await expectGraphQLError(
      run(roleMutations.deleteRole, {}, { id: 'r1' }, mockContext(prisma)),
      'CONFLICT',
    )
    expect(prisma.role.delete).not.toHaveBeenCalled()
    await run(roleMutations.deleteRole, {}, { id: 'r1' }, mockContext(prisma))
    expect(prisma.personRole.count).toHaveBeenCalledWith({ where: { roleId: 'r1' } })
    expect(prisma.role.delete).toHaveBeenCalledWith({ where: { id: 'r1' } })
  })
})

describe('assignRole', () => {
  const assign = (prisma: ReturnType<typeof mockPrisma>, input: Record<string, unknown>) =>
    run(
      roleMutations.assignRole,
      {},
      { input: { personId: 'p1', roleCode: 'BOARD_PRESIDENT', ...input } },
      mockContext(prisma),
    )

  function ready(role: object = president) {
    const prisma = mockPrisma()
    prisma.role.findUnique.mockResolvedValue(role)
    prisma.person.findUnique.mockResolvedValue({ id: 'p1' })
    prisma.unitOwner.count.mockResolvedValue(1)
    prisma.personRole.count.mockResolvedValue(0)
    return prisma
  }

  it('creates the assignment with open-ended dates by default', async () => {
    const prisma = ready()
    await assign(prisma, {})
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prisma.unitOwner.count).toHaveBeenCalledWith({ where: { personId: 'p1' } })
    expect(prisma.personRole.create).toHaveBeenCalledWith({
      data: { personId: 'p1', roleId: 'r-pres', serviceStart: null, serviceEnd: null },
    })
  })

  it('rejects an unknown role code', async () => {
    const prisma = ready()
    prisma.role.findUnique.mockResolvedValue(null)
    await expectGraphQLError(
      assign(prisma, { roleCode: 'KING' }),
      'BAD_USER_INPUT',
      'No role with code "KING".',
    )
  })

  it('rejects a missing person', async () => {
    const prisma = ready()
    prisma.person.findUnique.mockResolvedValue(null)
    await expectGraphQLError(assign(prisma, {}), 'BAD_USER_INPUT', 'No person with id p1.')
  })

  it('rejects serviceEnd before serviceStart', async () => {
    const prisma = ready()
    await expectGraphQLError(
      assign(prisma, { serviceStart: day('2027-01-01'), serviceEnd: day('2026-12-31') }),
      'BAD_USER_INPUT',
      'serviceEnd cannot be before serviceStart.',
    )
    expect(prisma.personRole.create).not.toHaveBeenCalled()
  })

  it('requires board members to own a unit', async () => {
    const prisma = ready()
    prisma.unitOwner.count.mockResolvedValue(0)
    await expectGraphQLError(
      assign(prisma, {}),
      'BAD_USER_INPUT',
      'President is a board role: the person must own a unit.',
    )
    expect(prisma.personRole.create).not.toHaveBeenCalled()
  })

  it('lets a non-owner hold a role that is not a board role', async () => {
    const prisma = ready(supervisor)
    prisma.unitOwner.count.mockResolvedValue(0)
    await assign(prisma, { roleCode: 'BUILDING_SUPERVISOR' })
    expect(prisma.unitOwner.count).not.toHaveBeenCalled()
    expect(prisma.personRole.create).toHaveBeenCalledOnce()
  })

  it('is a CONFLICT when the person already serves in the role during the period', async () => {
    const prisma = ready(associate)
    prisma.personRole.count.mockResolvedValueOnce(1)
    await expectGraphQLError(
      assign(prisma, { serviceStart: day('2027-01-01') }),
      'CONFLICT',
      'This person already serves as Associate during that period.',
    )
    expect(prisma.personRole.count).toHaveBeenCalledWith({
      where: {
        roleId: 'r-assoc',
        id: undefined,
        personId: 'p1',
        AND: [{}, { OR: [{ serviceEnd: null }, { serviceEnd: { gte: day('2027-01-01') } }] }],
      },
    })
  })

  it('is a CONFLICT when maxHolders is reached for an overlapping period', async () => {
    const prisma = ready()
    prisma.personRole.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1)
    const period = { serviceStart: day('2027-01-01'), serviceEnd: day('2028-12-31') }
    await expectGraphQLError(assign(prisma, period), 'CONFLICT', /allows 1 holder/)
    expect(prisma.personRole.count).toHaveBeenLastCalledWith({
      where: {
        roleId: 'r-pres',
        id: undefined,
        AND: [
          { OR: [{ serviceStart: null }, { serviceStart: { lte: period.serviceEnd } }] },
          { OR: [{ serviceEnd: null }, { serviceEnd: { gte: period.serviceStart } }] },
        ],
      },
    })
    expect(prisma.personRole.create).not.toHaveBeenCalled()
  })

  it('does not count holders for roles without a limit', async () => {
    const prisma = ready(associate)
    await assign(prisma, {})
    expect(prisma.personRole.count).toHaveBeenCalledOnce()
    expect(prisma.personRole.create).toHaveBeenCalledOnce()
  })
})

describe('updateRoleAssignment', () => {
  const stored = {
    id: 'a1',
    personId: 'p1',
    roleId: 'r-pres',
    serviceStart: day('2026-01-01'),
    serviceEnd: null,
    role: president,
  }

  it('keeps omitted dates and re-checks the rules, excluding this assignment', async () => {
    const prisma = mockPrisma()
    prisma.personRole.findUniqueOrThrow.mockResolvedValue(stored)
    prisma.unitOwner.count.mockResolvedValue(1)
    prisma.personRole.count.mockResolvedValue(0)
    await run(
      roleMutations.updateRoleAssignment,
      {},
      { id: 'a1', input: { serviceEnd: day('2027-12-31') } },
      mockContext(prisma),
    )
    expect(prisma.personRole.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: 'a1' },
      include: { role: true },
    })
    expect(prisma.personRole.count).toHaveBeenLastCalledWith({
      where: expect.objectContaining({ roleId: 'r-pres', id: { not: 'a1' } }) as unknown,
    })
    expect(prisma.personRole.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { serviceStart: day('2026-01-01'), serviceEnd: day('2027-12-31') },
    })
  })

  it('null clears a date', async () => {
    const prisma = mockPrisma()
    prisma.personRole.findUniqueOrThrow.mockResolvedValue(stored)
    prisma.unitOwner.count.mockResolvedValue(1)
    prisma.personRole.count.mockResolvedValue(0)
    await run(
      roleMutations.updateRoleAssignment,
      {},
      { id: 'a1', input: { serviceStart: null } },
      mockContext(prisma),
    )
    expect(prisma.personRole.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { serviceStart: null, serviceEnd: null },
    })
  })

  it('rejects an end before the stored start', async () => {
    const prisma = mockPrisma()
    prisma.personRole.findUniqueOrThrow.mockResolvedValue(stored)
    await expectGraphQLError(
      run(
        roleMutations.updateRoleAssignment,
        {},
        { id: 'a1', input: { serviceEnd: day('2025-06-30') } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
    )
    expect(prisma.personRole.update).not.toHaveBeenCalled()
  })

  it('removeRoleAssignment deletes by id', async () => {
    const prisma = mockPrisma()
    await run(roleMutations.removeRoleAssignment, {}, { id: 'a1' }, mockContext(prisma))
    expect(prisma.personRole.delete).toHaveBeenCalledWith({ where: { id: 'a1' } })
  })
})

describe('Role fields', () => {
  it('holders defaults to people serving now, by name', async () => {
    const prisma = mockPrisma()
    const assignments = mockRelation(prisma.role, 'assignments', [{ id: 'a1' }])
    await run(Role.holders, { id: 'r1' }, { current: true }, mockContext(prisma))
    expect(assignments).toHaveBeenCalledWith({
      where: servingToday,
      orderBy: [{ person: { name: 'asc' } }, { serviceStart: 'asc' }],
    })
    await run(Role.holders, { id: 'r1' }, { current: false }, mockContext(prisma))
    expect(assignments).toHaveBeenLastCalledWith(expect.objectContaining({ where: {} }))
  })
})

describe('RoleAssignment fields', () => {
  const assignment = {
    id: 'a1',
    personId: 'p1',
    roleId: 'r-pres',
    serviceStart: null,
    serviceEnd: null,
  }

  it('flattens the person and role', async () => {
    const prisma = mockPrisma()
    prisma.person.findUniqueOrThrow.mockResolvedValue({
      id: 'p1',
      name: 'Jane',
      email: 'j@x.com',
      phone: null,
      photoUrl: null,
    })
    prisma.role.findUniqueOrThrow.mockResolvedValue({ ...president, sortOrder: 1 })
    const context = mockContext(prisma)
    await expect(run(RoleAssignment.name, assignment, {}, context)).resolves.toBe('Jane')
    await expect(run(RoleAssignment.email, assignment, {}, context)).resolves.toBe('j@x.com')
    await expect(run(RoleAssignment.roleCode, assignment, {}, context)).resolves.toBe(
      'BOARD_PRESIDENT',
    )
    await expect(run(RoleAssignment.roleName, assignment, {}, context)).resolves.toBe('President')
    await expect(run(RoleAssignment.isBoard, assignment, {}, context)).resolves.toBe(true)
    expect(prisma.person.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'p1' } })
    expect(prisma.role.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'r-pres' } })
  })

  it('unitNumbers lists the units the person owns, sorted', async () => {
    const prisma = mockPrisma()
    const ownerships = mockRelation(prisma.person, 'ownerships', [
      { unit: { number: '304' } },
      { unit: { number: '102' } },
    ])
    await expect(
      run(RoleAssignment.unitNumbers, assignment, {}, mockContext(prisma)),
    ).resolves.toEqual(['102', '304'])
    expect(ownerships).toHaveBeenCalledWith({ select: { unit: { select: { number: true } } } })
  })

  it.each([
    ['open-ended', null, null, true],
    ['started today', '2027-03-15', null, true],
    ['ends today', null, '2027-03-15', true],
    ['ended yesterday', null, '2027-03-14', false],
    ['starts tomorrow', '2027-03-16', null, false],
  ])('isCurrent: %s', async (_case, start, end, expected) => {
    const prisma = mockPrisma()
    const period = { serviceStart: start ? day(start) : null, serviceEnd: end ? day(end) : null }
    await expect(
      run(RoleAssignment.isCurrent, { ...assignment, ...period }, {}, mockContext(prisma)),
    ).resolves.toBe(expected)
  })
})

describe('Person role fields', () => {
  it('isMember is true when the person owns a unit', async () => {
    const prisma = mockPrisma()
    const ownerships = mockRelation(prisma.person, 'ownerships', [{ id: 'o1' }])
    await expect(
      run(personRoleFields.isMember, { id: 'p1' }, {}, mockContext(prisma)),
    ).resolves.toBe(true)
    expect(ownerships).toHaveBeenCalledWith({ select: { id: true }, take: 1 })
    mockRelation(prisma.person, 'ownerships', [])
    await expect(
      run(personRoleFields.isMember, { id: 'p1' }, {}, mockContext(prisma)),
    ).resolves.toBe(false)
  })

  it('roles defaults to current ones, by role order', async () => {
    const prisma = mockPrisma()
    const roles = mockRelation(prisma.person, 'roles', [])
    await run(personRoleFields.roles, { id: 'p1' }, { current: true }, mockContext(prisma))
    expect(roles).toHaveBeenCalledWith({
      where: servingToday,
      orderBy: [{ role: { sortOrder: 'asc' } }, { serviceStart: 'asc' }],
    })
  })
})
