import { describe, expect, it, vi } from 'vitest'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
} from '../../test/helpers.ts'
import { Unit, UnitOwner, UnitResident, unitMutations, unitQueries } from './units.ts'
import { unitCountsInclude } from './buildings.ts'

const link = { id: 'l1', unitId: 'u1', personId: 'p1' }
const person = {
  id: 'p1',
  name: 'Jane Doe',
  email: 'jane@example.com',
  phone: '305-555-0100',
  photoUrl: null,
}

describe('unit queries', () => {
  it('units are ordered by number, optionally on one floor', async () => {
    const prisma = mockPrisma()
    prisma.unit.findMany.mockResolvedValue([])
    await run(unitQueries.units, {}, {}, mockContext(prisma))
    expect(prisma.unit.findMany).toHaveBeenLastCalledWith({
      where: {},
      orderBy: { number: 'asc' },
      include: unitCountsInclude,
    })
    await run(unitQueries.units, {}, { floor: 2 }, mockContext(prisma))
    expect(prisma.unit.findMany).toHaveBeenLastCalledWith({
      where: { floor: 2 },
      orderBy: { number: 'asc' },
      include: unitCountsInclude,
    })
  })

  it('unit finds one by number in a building', async () => {
    const prisma = mockPrisma()
    await run(unitQueries.unit, {}, { number: '101', buildingId: 'b1' }, mockContext(prisma))
    expect(prisma.unit.findUnique).toHaveBeenCalledWith({
      where: { buildingId_number: { buildingId: 'b1', number: '101' } },
    })
  })

  it('unit without a building finds the only match, and refuses an ambiguous number', async () => {
    const prisma = mockPrisma()
    prisma.unit.findMany.mockResolvedValueOnce([{ id: 'u1' }]).mockResolvedValueOnce([])
    await expect(
      run(unitQueries.unit, {}, { number: '101' }, mockContext(prisma)),
    ).resolves.toEqual({
      id: 'u1',
    })
    expect(prisma.unit.findMany).toHaveBeenCalledWith({ where: { number: '101' }, take: 2 })
    await expect(
      run(unitQueries.unit, {}, { number: '999' }, mockContext(prisma)),
    ).resolves.toBeNull()

    prisma.unit.findMany.mockResolvedValue([{ id: 'u1' }, { id: 'u2' }])
    await expectGraphQLError(
      run(unitQueries.unit, {}, { number: '101' }, mockContext(prisma)),
      'BAD_USER_INPUT',
      /buildingId/,
    )
  })
})

describe('unit mutations', () => {
  it('createUnit stores the input in an existing building', async () => {
    const prisma = mockPrisma()
    const input = { buildingId: 'b1', number: '101', floor: 1 }
    prisma.building.findUnique.mockResolvedValueOnce({ id: 'b1' }).mockResolvedValueOnce(null)
    await run(unitMutations.createUnit, {}, { input }, mockContext(prisma))
    expect(prisma.unit.create).toHaveBeenCalledWith({ data: input })
    await expectGraphQLError(
      run(unitMutations.createUnit, {}, { input }, mockContext(prisma)),
      'BAD_USER_INPUT',
    )
  })

  it.each(['number', 'floor'])('updateUnit rejects a null %s', async (field) => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        unitMutations.updateUnit,
        {},
        { id: 'u1', input: { [field]: null } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
    )
  })

  it('updateUnit changes only what is sent', async () => {
    const prisma = mockPrisma()
    await run(unitMutations.updateUnit, {}, { id: 'u1', input: { floor: 3 } }, mockContext(prisma))
    expect(prisma.unit.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { number: undefined, floor: 3 },
    })
  })

  it('deleteUnit is a CONFLICT while the unit has transactions', async () => {
    const prisma = mockPrisma()
    prisma.transaction.count.mockResolvedValue(1)
    await expectGraphQLError(
      run(unitMutations.deleteUnit, {}, { id: 'u1' }, mockContext(prisma)),
      'CONFLICT',
      /transactions/,
    )
    expect(prisma.transaction.count).toHaveBeenCalledWith({
      where: { transacteeType: 'UNIT', transacteeId: 'u1' },
    })
    expect(prisma.unit.delete).not.toHaveBeenCalled()
  })

  it('deleteUnit is a CONFLICT while the unit has documents', async () => {
    const prisma = mockPrisma()
    prisma.transaction.count.mockResolvedValue(0)
    prisma.document.count.mockResolvedValue(1)
    await expectGraphQLError(
      run(unitMutations.deleteUnit, {}, { id: 'u1' }, mockContext(prisma)),
      'CONFLICT',
      /documents/,
    )
    expect(prisma.document.count).toHaveBeenCalledWith({
      where: { resourceType: 'UNIT', resourceId: 'u1', deletedAt: null },
    })
    expect(prisma.unit.delete).not.toHaveBeenCalled()
  })

  it('deleteUnit deletes a unit with no transactions or documents', async () => {
    const prisma = mockPrisma()
    prisma.transaction.count.mockResolvedValue(0)
    prisma.document.count.mockResolvedValue(0)
    await run(unitMutations.deleteUnit, {}, { id: 'u1' }, mockContext(prisma))
    expect(prisma.unit.delete).toHaveBeenCalledWith({ where: { id: 'u1' } })
  })

  describe.each([
    ['addUnitOwner', 'unitOwner', { ownerSince: null }],
    ['addUnitResident', 'unitResident', { residentSince: null, type: 'TENANT' }],
  ] as const)('%s', (mutation, model, extra) => {
    it('links an existing person', async () => {
      const prisma = mockPrisma()
      prisma.person.findUnique.mockResolvedValue({ archivedAt: null })
      prisma[model].create.mockResolvedValue({ id: 'l1' })
      const input = { unitId: 'u1', personId: 'p1', ...extra }
      await run(unitMutations[mutation], {}, { input }, mockContext(prisma))
      expect(prisma.person.create).not.toHaveBeenCalled()
      expect(prisma[model].create).toHaveBeenCalledWith({
        data: { unitId: 'u1', personId: 'p1', ...extra },
      })
    })

    it.each([
      ['an unknown', null, /no person/],
      ['an archived', { archivedAt: new Date() }, /archived/],
    ])('refuses %s person', async (_case, found, message) => {
      const prisma = mockPrisma()
      prisma.person.findUnique.mockResolvedValue(found)
      const input = { unitId: 'u1', personId: 'p1', ...extra }
      await expectGraphQLError(
        run(unitMutations[mutation], {}, { input }, mockContext(prisma)),
        'BAD_USER_INPUT',
        message,
      )
      expect(prisma[model].create).not.toHaveBeenCalled()
    })

    it('creates the person in the same transaction', async () => {
      const prisma = mockPrisma()
      prisma.person.create.mockResolvedValue({ id: 'new-person' })
      const input = { unitId: 'u1', person: { name: 'John Roe' }, ...extra }
      await run(unitMutations[mutation], {}, { input }, mockContext(prisma))
      expect(prisma.$transaction).toHaveBeenCalledOnce()
      expect(prisma.person.create).toHaveBeenCalledWith({ data: { name: 'John Roe' } })
      expect(prisma[model].create).toHaveBeenCalledWith({
        data: { unitId: 'u1', personId: 'new-person', ...extra },
      })
    })

    it.each([
      ['both', { personId: 'p1', person: { name: 'John Roe' } }],
      ['neither', {}],
    ])('rejects %s personId and person', async (_case, who) => {
      const prisma = mockPrisma()
      await expectGraphQLError(
        run(
          unitMutations[mutation],
          {},
          { input: { unitId: 'u1', ...who, ...extra } },
          mockContext(prisma),
        ),
        'BAD_USER_INPUT',
        'Give exactly one of personId or person.',
      )
      expect(prisma.person.create).not.toHaveBeenCalled()
      expect(prisma[model].create).not.toHaveBeenCalled()
    })
  })

  it('updateUnitOwner sets or clears ownerSince', async () => {
    const prisma = mockPrisma()
    await run(
      unitMutations.updateUnitOwner,
      {},
      { id: 'l1', ownerSince: null },
      mockContext(prisma),
    )
    expect(prisma.unitOwner.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { ownerSince: null },
    })
  })

  it('updateUnitResident clears residentSince but rejects a null type', async () => {
    const prisma = mockPrisma()
    await run(
      unitMutations.updateUnitResident,
      {},
      { id: 'l1', residentSince: null, type: 'OWNER' },
      mockContext(prisma),
    )
    expect(prisma.unitResident.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { residentSince: null, type: 'OWNER' },
    })
    await expectGraphQLError(
      run(unitMutations.updateUnitResident, {}, { id: 'l1', type: null }, mockContext(prisma)),
      'BAD_USER_INPUT',
      'type cannot be null.',
    )
  })

  it('removeUnitOwner and removeUnitResident delete the link', async () => {
    const prisma = mockPrisma()
    await run(unitMutations.removeUnitOwner, {}, { id: 'l1' }, mockContext(prisma))
    await run(unitMutations.removeUnitResident, {}, { id: 'l2' }, mockContext(prisma))
    expect(prisma.unitOwner.delete).toHaveBeenCalledWith({ where: { id: 'l1' } })
    expect(prisma.unitResident.delete).toHaveBeenCalledWith({ where: { id: 'l2' } })
  })
})

describe('Unit fields', () => {
  const unit = { id: 'u1' }

  it('owners are active people by default, oldest first, then in the order added', async () => {
    const prisma = mockPrisma()
    const owners = mockRelation(prisma.unit, 'owners', [link])
    const orderBy = [{ ownerSince: 'asc' }, { createdAt: 'asc' }]
    await expect(run(Unit.owners, unit, {}, mockContext(prisma))).resolves.toEqual([link])
    expect(owners).toHaveBeenLastCalledWith({ where: { person: { archivedAt: null } }, orderBy })
    await run(Unit.owners, unit, { filterByStatus: 'ARCHIVED' }, mockContext(prisma))
    expect(owners).toHaveBeenLastCalledWith({
      where: { person: { archivedAt: { not: null } } },
      orderBy,
    })
  })

  it('residents lists everyone; tenants only type TENANT', async () => {
    const prisma = mockPrisma()
    const order = [{ residentSince: 'asc' }, { createdAt: 'asc' }]
    const residents = mockRelation(prisma.unit, 'residents', [link])
    const active = { person: { archivedAt: null } }
    await run(Unit.residents, unit, {}, mockContext(prisma))
    expect(residents).toHaveBeenLastCalledWith({ where: active, orderBy: order })
    await run(Unit.tenants, unit, {}, mockContext(prisma))
    expect(residents).toHaveBeenLastCalledWith({
      where: { type: 'TENANT', ...active },
      orderBy: order,
    })
  })

  it('relation lists are empty when the unit is gone', async () => {
    const prisma = mockPrisma()
    mockRelation(prisma.unit, 'owners', null)
    await expect(run(Unit.owners, unit, {}, mockContext(prisma))).resolves.toEqual([])
  })

  it("transactions come from the request's batch loader, filtered by year and person", async () => {
    const first = { id: 't1', personId: 'p1', group: { year: 2027 } }
    const second = { id: 't2', personId: null, group: { year: 2027 } }
    const third = { id: 't3', personId: 'p1', group: { year: 2026 } }
    const transactionsByTransactee = vi.fn().mockResolvedValue([first, second, third])
    const context = mockContext(mockPrisma(), { transactionsByTransactee })
    const list = (args: object) => run(Unit.transactions, unit, args, context)
    await expect(list({})).resolves.toEqual([first, second, third])
    await expect(list({ year: 2027 })).resolves.toEqual([first, second])
    await expect(list({ year: 2027, personId: 'p1' })).resolves.toEqual([first])
    expect(transactionsByTransactee).toHaveBeenCalledWith('UNIT', 'u1')
  })

  it('building is the one it belongs to', async () => {
    const prisma = mockPrisma()
    await run(Unit.building, { ...unit, buildingId: 'b1' }, {}, mockContext(prisma))
    expect(prisma.building.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'b1' } })
  })

  it('balanceCents is the stored charges minus payments', async () => {
    const totals = { ...unit, chargedCents: 25000, paidCents: 10000 }
    await expect(run(Unit.balanceCents, totals, {}, mockContext(mockPrisma()))).resolves.toBe(15000)
  })

  it("documents come from the request's batch loader", async () => {
    const documentsByResource = vi.fn().mockResolvedValue([])
    await run(Unit.documents, unit, {}, mockContext(mockPrisma(), { documentsByResource }))
    expect(documentsByResource).toHaveBeenCalledWith('UNIT', 'u1')
  })
})

describe.each([
  ['UnitOwner', UnitOwner],
  ['UnitResident', UnitResident],
] as const)('%s person and unit details', (_name, resolvers) => {
  it.each([
    ['name', 'Jane Doe'],
    ['email', 'jane@example.com'],
    ['phone', '305-555-0100'],
    ['photoUrl', null],
  ] as const)('%s comes from the person', async (field, value) => {
    const prisma = mockPrisma()
    prisma.person.findUniqueOrThrow.mockResolvedValue(person)
    await expect(run(resolvers[field], link, {}, mockContext(prisma))).resolves.toBe(value)
    expect(prisma.person.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'p1' } })
  })

  it('person, unit and unitNumber load the linked records', async () => {
    const prisma = mockPrisma()
    prisma.person.findUniqueOrThrow.mockResolvedValue(person)
    prisma.unit.findUniqueOrThrow.mockResolvedValue({ id: 'u1', number: '101' })
    await expect(run(resolvers.person, link, {}, mockContext(prisma))).resolves.toBe(person)
    await expect(run(resolvers.unitNumber, link, {}, mockContext(prisma))).resolves.toBe('101')
    await expect(run(resolvers.unit, link, {}, mockContext(prisma))).resolves.toEqual({
      id: 'u1',
      number: '101',
    })
    expect(prisma.unit.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'u1' } })
  })
})

describe('isResident / isOwner', () => {
  const where = { unitId_personId: { unitId: 'u1', personId: 'p1' } }

  it('UnitOwner.isResident checks for a residence in the same unit', async () => {
    const prisma = mockPrisma()
    prisma.unitResident.findUnique.mockResolvedValueOnce({ id: 'r1' }).mockResolvedValueOnce(null)
    await expect(run(UnitOwner.isResident, link, {}, mockContext(prisma))).resolves.toBe(true)
    await expect(run(UnitOwner.isResident, link, {}, mockContext(prisma))).resolves.toBe(false)
    expect(prisma.unitResident.findUnique).toHaveBeenCalledWith({ where, select: { id: true } })
  })

  it('UnitResident.isOwner checks for an ownership of the same unit', async () => {
    const prisma = mockPrisma()
    prisma.unitOwner.findUnique.mockResolvedValueOnce({ id: 'o1' }).mockResolvedValueOnce(null)
    await expect(run(UnitResident.isOwner, link, {}, mockContext(prisma))).resolves.toBe(true)
    await expect(run(UnitResident.isOwner, link, {}, mockContext(prisma))).resolves.toBe(false)
    expect(prisma.unitOwner.findUnique).toHaveBeenCalledWith({ where, select: { id: true } })
  })
})
