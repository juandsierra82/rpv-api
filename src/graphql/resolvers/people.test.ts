import { describe, expect, it, vi } from 'vitest'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
} from '../../test/helpers.ts'
import { Person, personMutations, personQueries } from './people.ts'

describe('person queries', () => {
  it('people are ordered by name', async () => {
    const prisma = mockPrisma()
    prisma.person.findMany.mockResolvedValue([])
    await run(personQueries.people, {}, {}, mockContext(prisma))
    expect(prisma.person.findMany).toHaveBeenCalledWith({ orderBy: { name: 'asc' } })
  })

  it('person finds one by id', async () => {
    const prisma = mockPrisma()
    prisma.person.findUnique.mockResolvedValue({ id: 'p1' })
    await expect(run(personQueries.person, {}, { id: 'p1' }, mockContext(prisma))).resolves.toEqual(
      {
        id: 'p1',
      },
    )
  })
})

describe('person mutations', () => {
  it('createPerson stores the input', async () => {
    const prisma = mockPrisma()
    const input = { name: 'Jane Doe', email: 'jane@example.com' }
    await run(personMutations.createPerson, {}, { input }, mockContext(prisma))
    expect(prisma.person.create).toHaveBeenCalledWith({ data: input })
  })

  it('updatePerson lets optional fields be cleared', async () => {
    const prisma = mockPrisma()
    await run(
      personMutations.updatePerson,
      {},
      { id: 'p1', input: { phone: null } },
      mockContext(prisma),
    )
    expect(prisma.person.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { name: undefined, email: undefined, phone: null, photoUrl: undefined },
    })
  })

  it('updatePerson rejects a null name', async () => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        personMutations.updatePerson,
        {},
        { id: 'p1', input: { name: null } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
      'name cannot be null.',
    )
  })

  it('deletePerson is a CONFLICT while the person has documents', async () => {
    const prisma = mockPrisma()
    prisma.document.count.mockResolvedValue(2)
    await expectGraphQLError(
      run(personMutations.deletePerson, {}, { id: 'p1' }, mockContext(prisma)),
      'CONFLICT',
    )
    expect(prisma.document.count).toHaveBeenCalledWith({
      where: { resourceType: 'PERSON', resourceId: 'p1' },
    })
    expect(prisma.person.delete).not.toHaveBeenCalled()
  })

  it('deletePerson deletes when the person has no documents', async () => {
    const prisma = mockPrisma()
    prisma.document.count.mockResolvedValue(0)
    prisma.person.delete.mockResolvedValue({ id: 'p1' })
    await expect(
      run(personMutations.deletePerson, {}, { id: 'p1' }, mockContext(prisma)),
    ).resolves.toEqual({ id: 'p1' })
  })
})

describe('Person fields', () => {
  it('user is the account linked to the person', async () => {
    const prisma = mockPrisma()
    await run(Person.user, { id: 'p1' }, {}, mockContext(prisma))
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { personId: 'p1' } })
  })

  it('ownerships and residences load through the relation, oldest first', async () => {
    const prisma = mockPrisma()
    const ownerships = mockRelation(prisma.person, 'ownerships', [{ id: 'o1' }])
    await expect(run(Person.ownerships, { id: 'p1' }, {}, mockContext(prisma))).resolves.toEqual([
      { id: 'o1' },
    ])
    expect(prisma.person.findUnique).toHaveBeenCalledWith({ where: { id: 'p1' } })
    expect(ownerships).toHaveBeenCalledWith({ orderBy: { ownerSince: 'asc' } })

    const residences = mockRelation(prisma.person, 'residences', null)
    await expect(run(Person.residences, { id: 'p1' }, {}, mockContext(prisma))).resolves.toEqual([])
    expect(residences).toHaveBeenCalledWith({ orderBy: { residentSince: 'asc' } })
  })

  it("documents come from the request's batch loader", async () => {
    const documentsByResource = vi.fn().mockResolvedValue([{ id: 'd1' }])
    const context = mockContext(mockPrisma(), { documentsByResource })
    await expect(run(Person.documents, { id: 'p1' }, {}, context)).resolves.toEqual([{ id: 'd1' }])
    expect(documentsByResource).toHaveBeenCalledWith('PERSON', 'p1')
  })
})
