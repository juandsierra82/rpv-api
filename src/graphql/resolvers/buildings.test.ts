import { describe, expect, it, vi } from 'vitest'
import { expectGraphQLError, mockContext, mockPrisma, run } from '../../test/helpers.ts'
import { Building, buildingMutations, buildingQueries, unitCountsInclude } from './buildings.ts'

const building = {
  id: 'b1',
  name: 'Royal Palm Villas',
  street: '1821 Jefferson Avenue',
  city: 'Miami Beach',
  state: 'FL',
  zip: '33139',
  phone: null,
}

describe('building queries', () => {
  it('buildings are by name; building without an id is the first one', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    await run(buildingQueries.buildings, {}, {}, context)
    expect(prisma.building.findMany).toHaveBeenCalledWith({ orderBy: { name: 'asc' } })
    await run(buildingQueries.building, {}, {}, context)
    expect(prisma.building.findFirst).toHaveBeenCalledWith({ orderBy: { name: 'asc' } })
    await run(buildingQueries.building, {}, { id: 'b1' }, context)
    expect(prisma.building.findUnique).toHaveBeenCalledWith({ where: { id: 'b1' } })
  })
})

describe('Building fields', () => {
  it('address joins the parts', async () => {
    await expect(run(Building.address, building, {}, mockContext(mockPrisma()))).resolves.toBe(
      '1821 Jefferson Avenue, Miami Beach, FL 33139',
    )
  })

  it('units load with their active owner and resident counts in one query', async () => {
    const prisma = mockPrisma()
    await run(Building.units, building, { floor: 2 }, mockContext(prisma))
    expect(prisma.unit.findMany).toHaveBeenCalledWith({
      where: { buildingId: 'b1', floor: 2 },
      orderBy: { number: 'asc' },
      include: unitCountsInclude,
    })
    expect(unitCountsInclude).toEqual({
      _count: {
        select: {
          owners: { where: { person: { archivedAt: null } } },
          residents: { where: { person: { archivedAt: null } } },
        },
      },
    })
  })

  it("projects are the building's", async () => {
    const prisma = mockPrisma()
    await run(Building.projects, building, {}, mockContext(prisma))
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { buildingId: 'b1' },
      orderBy: [{ projectedStartDate: 'desc' }, { name: 'asc' }],
    })
  })

  it('committees list newest first, optionally of one type', async () => {
    const prisma = mockPrisma()
    await run(Building.committees, building, { type: 'BOARD' }, mockContext(prisma))
    expect(prisma.committee.findMany).toHaveBeenCalledWith({
      where: { buildingId: 'b1', type: 'BOARD' },
      orderBy: [{ startDate: 'desc' }, { type: 'asc' }],
    })
  })

  it('committee(type) is the current one in this building', async () => {
    const prisma = mockPrisma()
    const asOf = new Date('2027-06-01T00:00:00.000Z')
    await run(Building.committee, building, { type: 'DISCIPLINARY', asOf }, mockContext(prisma))
    expect(prisma.committee.findFirst).toHaveBeenCalledWith({
      where: { type: 'DISCIPLINARY', buildingId: 'b1', startDate: { lte: asOf } },
      orderBy: { startDate: 'desc' },
    })
  })

  it('documents come from the batch loader, optionally of one type', async () => {
    const documentsByResource = vi.fn().mockResolvedValue([
      { id: 'd1', type: 'NOTICE' },
      { id: 'd2', type: 'GENERAL' },
    ])
    const context = mockContext(mockPrisma(), { documentsByResource })
    await expect(run(Building.documents, building, { type: 'NOTICE' }, context)).resolves.toEqual([
      { id: 'd1', type: 'NOTICE' },
    ])
    expect(documentsByResource).toHaveBeenCalledWith('BUILDING', 'b1')
  })
})

describe('building mutations', () => {
  it('createBuilding stores the input; updateBuilding refuses null required fields', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    const input = {
      name: building.name,
      street: building.street,
      city: building.city,
      state: building.state,
      zip: building.zip,
    }
    await run(buildingMutations.createBuilding, {}, { input }, context)
    expect(prisma.building.create).toHaveBeenCalledWith({ data: input })
    await run(buildingMutations.updateBuilding, {}, { id: 'b1', input: { phone: null } }, context)
    expect(prisma.building.update).toHaveBeenCalledWith({
      where: { id: 'b1' },
      data: {
        name: undefined,
        street: undefined,
        city: undefined,
        state: undefined,
        zip: undefined,
        phone: null,
      },
    })
    await expectGraphQLError(
      run(buildingMutations.updateBuilding, {}, { id: 'b1', input: { zip: null } }, context),
      'BAD_USER_INPUT',
    )
  })

  it('deleteBuilding is a CONFLICT while it has units, committees, projects or documents', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    prisma.unit.count.mockResolvedValueOnce(21).mockResolvedValue(0)
    prisma.committee.count.mockResolvedValue(0)
    prisma.project.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValue(0)
    await expectGraphQLError(
      run(buildingMutations.deleteBuilding, {}, { id: 'b1' }, context),
      'CONFLICT',
      /units, committees or projects/,
    )
    await expectGraphQLError(
      run(buildingMutations.deleteBuilding, {}, { id: 'b1' }, context),
      'CONFLICT',
      /units, committees or projects/,
    )
    prisma.document.count.mockResolvedValueOnce(1).mockResolvedValue(0)
    await expectGraphQLError(
      run(buildingMutations.deleteBuilding, {}, { id: 'b1' }, context),
      'CONFLICT',
      /documents/,
    )
    await run(buildingMutations.deleteBuilding, {}, { id: 'b1' }, context)
    expect(prisma.building.delete).toHaveBeenCalledWith({ where: { id: 'b1' } })
  })
})
