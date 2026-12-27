import { describe, expect, it } from 'vitest'
import { denyAll, expectGraphQLError, mockContext, mockPrisma, run } from '../../test/helpers.ts'
import { documentQueries } from './documents.ts'
import { Person } from './people.ts'
import { transactionQueries } from './transactions.ts'
import { Unit } from './units.ts'
import { userQueries } from './users.ts'

// Private data for a caller who may read shared data only (not an admin, not their unit or person).
const restricted = (prisma: ReturnType<typeof mockPrisma>) =>
  mockContext(prisma, { access: denyAll() })
const unit = { id: 'u1', chargedCents: 5000, paidCents: 0 }
const person = { id: 'p2' }

describe('read rules', () => {
  it("hide another unit's balance, ledger and documents without failing the list", async () => {
    const prisma = mockPrisma()
    const context = restricted(prisma)
    await expect(run(Unit.balanceCents, unit, {}, context)).resolves.toBeNull()
    await expect(run(Unit.transactions, unit, {}, context)).resolves.toEqual([])
    await expect(run(Unit.documents, unit, {}, context)).resolves.toEqual([])
    expect(context.transactionsByTransactee).not.toHaveBeenCalled()
    expect(context.documentsByResource).not.toHaveBeenCalled()
    expect(context.access.canReadUnit).toHaveBeenCalledWith('u1')
  })

  it("hide another person's account and documents", async () => {
    const prisma = mockPrisma()
    const context = restricted(prisma)
    await expect(run(Person.user, person, {}, context)).resolves.toBeNull()
    await expect(run(Person.documents, person, {}, context)).resolves.toEqual([])
    expect(prisma.user.findUnique).not.toHaveBeenCalled()
    expect(context.access.canReadPerson).toHaveBeenCalledWith('p2')
  })

  it("make another unit's transaction FORBIDDEN; a missing one is still null", async () => {
    const prisma = mockPrisma()
    prisma.transaction.findUnique.mockResolvedValueOnce({
      id: 't1',
      transacteeType: 'UNIT',
      transacteeId: 'u1',
    })
    await expectGraphQLError(
      run(transactionQueries.transaction, {}, { id: 't1' }, restricted(prisma)),
      'FORBIDDEN',
    )
    prisma.transaction.findUnique.mockResolvedValueOnce(null)
    await expect(
      run(transactionQueries.transaction, {}, { id: 'none' }, restricted(prisma)),
    ).resolves.toBeNull()
  })

  it.each([
    ['UNIT', 'canReadUnit'],
    ['PERSON', 'canReadPerson'],
  ] as const)("make a %s's document FORBIDDEN", async (resourceType, check) => {
    const prisma = mockPrisma()
    prisma.document.findFirst.mockResolvedValue({ id: 'd1', resourceType, resourceId: 'r1' })
    const context = restricted(prisma)
    await expectGraphQLError(run(documentQueries.document, {}, { id: 'd1' }, context), 'FORBIDDEN')
    expect(context.access[check]).toHaveBeenCalledWith('r1')
  })

  it.each([
    ['UNIT', 'canReadUnit'],
    ['PERSON', 'canReadPerson'],
  ] as const)('return no %s documents from resourceDocuments', async (resourceType, check) => {
    const prisma = mockPrisma()
    const context = restricted(prisma)
    await expect(
      run(documentQueries.resourceDocuments, {}, { resourceType, resourceId: 'r1' }, context),
    ).resolves.toEqual([])
    expect(prisma.document.findMany).not.toHaveBeenCalled()
    expect(context.access[check]).toHaveBeenCalledWith('r1')
  })

  it.each([
    ['resourceDocuments', { resourceType: 'PROJECT', resourceId: 'pr1', type: 'INVOICE' }],
    ['documents', {}],
    ['documentFolders', {}],
  ] as const)('%s leaves invoices out', async (query, args) => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([])
    const where = () =>
      (prisma.document.findMany.mock.lastCall as [{ where: object }] | undefined)?.[0].where
    await run(documentQueries[query], {}, args, restricted(prisma))
    expect(where()).toMatchObject({ NOT: { type: 'INVOICE' } })
    await run(documentQueries[query], {}, args, mockContext(prisma))
    expect(where()).not.toHaveProperty('NOT')
  })

  it("make a project's invoice FORBIDDEN, though its other documents are open", async () => {
    const prisma = mockPrisma()
    const contract = { id: 'd1', type: 'LEGAL', resourceType: 'PROJECT', resourceId: 'pr1' }
    const read = () => run(documentQueries.document, {}, { id: 'd1' }, restricted(prisma))
    prisma.document.findFirst.mockResolvedValue(contract)
    await expect(read()).resolves.toBe(contract)
    prisma.document.findFirst.mockResolvedValue({ ...contract, type: 'INVOICE' })
    await expectGraphQLError(read(), 'FORBIDDEN', /invoices/)
  })

  it("leave a project's transactions open to signed-in users", async () => {
    const prisma = mockPrisma()
    const transaction = { id: 't1', transacteeType: 'PROJECT', transacteeId: 'pr1' }
    prisma.transaction.findUnique.mockResolvedValue(transaction)
    await expect(
      run(transactionQueries.transaction, {}, { id: 't1' }, restricted(prisma)),
    ).resolves.toBe(transaction)
  })

  it.each([
    ['UNIT', 'FORBIDDEN'],
    ['PROJECT', null],
  ])(
    "give a %s transaction's documents the transaction's own rule",
    async (transacteeType, code) => {
      const prisma = mockPrisma()
      const owned = { id: 'd1', resourceType: 'TRANSACTION', resourceId: 't1' }
      prisma.document.findFirst.mockResolvedValue(owned)
      prisma.transaction.findUnique.mockResolvedValue({ transacteeType, transacteeId: 'x1' })
      const read = run(documentQueries.document, {}, { id: 'd1' }, restricted(prisma))
      if (code) await expectGraphQLError(read, code)
      else await expect(read).resolves.toBe(owned)
    },
  )

  it('hide the documents of a transaction that is gone', async () => {
    const prisma = mockPrisma()
    prisma.transaction.findUnique.mockResolvedValue(null)
    await expect(
      run(
        documentQueries.resourceDocuments,
        {},
        { resourceType: 'TRANSACTION', resourceId: 't1' },
        restricted(prisma),
      ),
    ).resolves.toEqual([])
  })

  it('make transaction groups and their documents admin-only', async () => {
    const prisma = mockPrisma()
    const context = restricted(prisma)
    const resource = { resourceType: 'TRANSACTION_GROUP', resourceId: 'g1' }
    prisma.document.findFirst.mockResolvedValue({ id: 'd1', ...resource })
    for (const promise of [
      run(transactionQueries.transactionGroups, {}, {}, context),
      run(transactionQueries.transactionGroup, {}, { id: 'g1' }, context),
      run(documentQueries.document, {}, { id: 'd1' }, context),
    ]) {
      await expectGraphQLError(promise, 'FORBIDDEN')
    }
    await expect(run(documentQueries.resourceDocuments, {}, resource, context)).resolves.toEqual([])
    expect(prisma.transactionGroup.findMany).not.toHaveBeenCalled()
  })

  it.each(['BUILDING', 'COMMITTEE', 'PROJECT', 'VENDOR'])(
    'leave %s documents open to signed-in users',
    async (resourceType) => {
      const prisma = mockPrisma()
      const owned = { id: 'd1', resourceType, resourceId: 'r1' }
      prisma.document.findFirst.mockResolvedValue(owned)
      prisma.document.findMany.mockResolvedValue([owned])
      const context = restricted(prisma)
      await expect(run(documentQueries.document, {}, { id: 'd1' }, context)).resolves.toBe(owned)
      await expect(
        run(documentQueries.resourceDocuments, {}, { resourceType, resourceId: 'r1' }, context),
      ).resolves.toEqual([owned])
    },
  )

  it('leave generic documents open', async () => {
    const prisma = mockPrisma()
    const generic = { id: 'd1', resourceType: null, resourceId: null }
    prisma.document.findFirst.mockResolvedValue(generic)
    await expect(run(documentQueries.document, {}, { id: 'd1' }, restricted(prisma))).resolves.toBe(
      generic,
    )
  })

  it('make users and user admin-only', async () => {
    const prisma = mockPrisma()
    await expectGraphQLError(run(userQueries.users, {}, {}, restricted(prisma)), 'FORBIDDEN')
    await expectGraphQLError(
      run(userQueries.user, {}, { id: 'x' }, restricted(prisma)),
      'FORBIDDEN',
    )
    expect(prisma.user.findMany).not.toHaveBeenCalled()
  })
})
