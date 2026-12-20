import { describe, expect, it } from 'vitest'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
} from '../../test/helpers.ts'
import { UnitTransaction, transactionMutations, transactionQueries } from './transactions.ts'

const date = new Date('2027-01-10T00:00:00.000Z')
const charge = { unitId: 'u1', kind: 'CHARGE', amountCents: 25000, date }

describe('unitTransaction query', () => {
  it('finds one entry by id', async () => {
    const prisma = mockPrisma()
    await run(transactionQueries.unitTransaction, {}, { id: 't1' }, mockContext(prisma))
    expect(prisma.unitTransaction.findUnique).toHaveBeenCalledWith({ where: { id: 't1' } })
  })
})

describe('createUnitTransaction', () => {
  it('stores a valid entry', async () => {
    const prisma = mockPrisma()
    prisma.unitTransaction.create.mockResolvedValue({ id: 't1' })
    await run(
      transactionMutations.createUnitTransaction,
      {},
      { input: charge },
      mockContext(prisma),
    )
    expect(prisma.unitTransaction.create).toHaveBeenCalledWith({ data: charge })
  })

  it.each([0, -100])('rejects an amount of %i', async (amountCents) => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        transactionMutations.createUnitTransaction,
        {},
        { input: { ...charge, amountCents } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
      'amountCents must be greater than 0.',
    )
    expect(prisma.unitTransaction.create).not.toHaveBeenCalled()
  })

  it('accepts appliesToId pointing to an entry of the same unit', async () => {
    const prisma = mockPrisma()
    prisma.unitTransaction.findUnique.mockResolvedValue({ unitId: 'u1' })
    const input = { ...charge, kind: 'PAYMENT', appliesToId: 't0' }
    await run(transactionMutations.createUnitTransaction, {}, { input }, mockContext(prisma))
    expect(prisma.unitTransaction.findUnique).toHaveBeenCalledWith({
      where: { id: 't0' },
      select: { unitId: true },
    })
    expect(prisma.unitTransaction.create).toHaveBeenCalledWith({ data: input })
  })

  it.each([
    ['a missing entry', null, 'appliesToId does not match an existing entry.'],
    ['another unit', { unitId: 'u2' }, 'An entry can only apply to an entry of the same unit.'],
  ])('rejects appliesToId pointing to %s', async (_case, target, message) => {
    const prisma = mockPrisma()
    prisma.unitTransaction.findUnique.mockResolvedValue(target)
    await expectGraphQLError(
      run(
        transactionMutations.createUnitTransaction,
        {},
        { input: { ...charge, appliesToId: 't0' } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
      message,
    )
    expect(prisma.unitTransaction.create).not.toHaveBeenCalled()
  })
})

describe('updateUnitTransaction', () => {
  it("checks appliesToId against the entry's own unit and updates", async () => {
    const prisma = mockPrisma()
    prisma.unitTransaction.findUniqueOrThrow.mockResolvedValue({ unitId: 'u1' })
    prisma.unitTransaction.findUnique.mockResolvedValue({ unitId: 'u1' })
    const input = { amountCents: 30000, notes: null, appliesToId: 't0' }
    await run(
      transactionMutations.updateUnitTransaction,
      {},
      { id: 't1', input },
      mockContext(prisma),
    )
    expect(prisma.unitTransaction.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: 't1' },
      select: { unitId: true },
    })
    expect(prisma.unitTransaction.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { ...input, kind: undefined, date: undefined },
    })
  })

  it('rejects an entry applying to itself', async () => {
    const prisma = mockPrisma()
    prisma.unitTransaction.findUniqueOrThrow.mockResolvedValue({ unitId: 'u1' })
    await expectGraphQLError(
      run(
        transactionMutations.updateUnitTransaction,
        {},
        { id: 't1', input: { appliesToId: 't1' } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
      'An entry cannot apply to itself.',
    )
    expect(prisma.unitTransaction.update).not.toHaveBeenCalled()
  })

  it.each(['kind', 'amountCents', 'date'])('rejects a null %s', async (field) => {
    const prisma = mockPrisma()
    prisma.unitTransaction.findUniqueOrThrow.mockResolvedValue({ unitId: 'u1' })
    await expectGraphQLError(
      run(
        transactionMutations.updateUnitTransaction,
        {},
        { id: 't1', input: { [field]: null } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
      `${field} cannot be null.`,
    )
  })

  it('rejects a non-positive amount before loading anything', async () => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        transactionMutations.updateUnitTransaction,
        {},
        { id: 't1', input: { amountCents: 0 } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
    )
    expect(prisma.unitTransaction.findUniqueOrThrow).not.toHaveBeenCalled()
  })
})

describe('deleteUnitTransaction', () => {
  it('deletes by id', async () => {
    const prisma = mockPrisma()
    await run(transactionMutations.deleteUnitTransaction, {}, { id: 't1' }, mockContext(prisma))
    expect(prisma.unitTransaction.delete).toHaveBeenCalledWith({ where: { id: 't1' } })
  })
})

describe('UnitTransaction fields', () => {
  const entry = { id: 't1', unitId: 'u1', personId: null, appliesToId: null }

  it('unit loads the entry unit', async () => {
    const prisma = mockPrisma()
    await run(UnitTransaction.unit, entry, {}, mockContext(prisma))
    expect(prisma.unit.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'u1' } })
  })

  it('person and appliesTo are null when not set', async () => {
    const prisma = mockPrisma()
    await expect(run(UnitTransaction.person, entry, {}, mockContext(prisma))).resolves.toBeNull()
    await expect(run(UnitTransaction.appliesTo, entry, {}, mockContext(prisma))).resolves.toBeNull()
    expect(prisma.person.findUnique).not.toHaveBeenCalled()
    expect(prisma.unitTransaction.findUnique).not.toHaveBeenCalled()
  })

  it('person and appliesTo load the linked records when set', async () => {
    const prisma = mockPrisma()
    const linked = { ...entry, personId: 'p1', appliesToId: 't0' }
    await run(UnitTransaction.person, linked, {}, mockContext(prisma))
    await run(UnitTransaction.appliesTo, linked, {}, mockContext(prisma))
    expect(prisma.person.findUnique).toHaveBeenCalledWith({ where: { id: 'p1' } })
    expect(prisma.unitTransaction.findUnique).toHaveBeenCalledWith({ where: { id: 't0' } })
  })

  it('appliedBy lists the entries that apply to this one, oldest first', async () => {
    const prisma = mockPrisma()
    const appliedBy = mockRelation(prisma.unitTransaction, 'appliedBy', [{ id: 't2' }])
    await expect(run(UnitTransaction.appliedBy, entry, {}, mockContext(prisma))).resolves.toEqual([
      { id: 't2' },
    ])
    expect(appliedBy).toHaveBeenCalledWith({ orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] })
  })
})
