import { describe, expect, it, vi } from 'vitest'
import {
  denyAll,
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
  type MockPrisma,
} from '../../test/helpers.ts'
import {
  Transaction,
  TransactionGroup,
  transactionMutations,
  transactionQueries,
} from './transactions.ts'

const date = new Date('2027-01-10T00:00:00.000Z')
const unitCharge = {
  transacteeType: 'UNIT',
  transacteeId: 'u1',
  kind: 'CHARGE',
  amountCents: 25000,
  description: 'Maintenance',
}
const projectCharge = { ...unitCharge, transacteeType: 'PROJECT', transacteeId: 'pr1' }
const withGroup = { group: true }

/** The full row saved for an input: everything not given is null. */
const row = (input: object, sortOrder = 0) => ({
  sortOrder,
  category: null,
  vendorId: null,
  fundingDirectiveId: null,
  dueDate: null,
  description: null,
  notes: null,
  personId: null,
  paidBy: null,
  method: null,
  appliesToId: null,
  ...input,
})

/** A database with unit u1, and project pr1 funded by directive f1. */
function ledgerPrisma({ charges = [] }: { charges?: object[] } = {}) {
  const prisma = mockPrisma()
  prisma.unit.findMany.mockResolvedValue([{ id: 'u1' }])
  prisma.project.findMany.mockResolvedValue([{ id: 'pr1' }])
  prisma.projectFunding.findMany.mockResolvedValue([{ projectId: 'pr1', fundingDirectiveId: 'f1' }])
  prisma.transaction.findMany.mockResolvedValue(charges)
  prisma.transaction.count.mockResolvedValue(0)
  return prisma
}

const createGroup = (prisma: MockPrisma, transactions: object[], input: object = {}) =>
  run(
    transactionMutations.createTransactionGroup,
    {},
    { input: { date, description: 'January maintenance', transactions, ...input } },
    mockContext(prisma),
  )

const group = {
  id: 'g1',
  number: 7,
  date,
  description: 'Roof bill',
  sentToAccountantAt: null,
  reversesGroupId: null,
  reversedBy: null,
  transactions: [{ id: 't1', ...row(projectCharge) }],
}

describe('transaction queries', () => {
  it('transaction finds one by id, with its group', async () => {
    const prisma = mockPrisma()
    await run(transactionQueries.transaction, {}, { id: 't1' }, mockContext(prisma))
    expect(prisma.transaction.findUnique).toHaveBeenCalledWith({
      where: { id: 't1' },
      include: withGroup,
    })
  })

  it.each([
    [undefined, undefined],
    [true, { not: null }],
    [false, null],
  ])('transactionGroups(sent: %s) filters by when they were sent', async (sent, expected) => {
    const prisma = mockPrisma()
    await run(transactionQueries.transactionGroups, {}, { from: date, sent }, mockContext(prisma))
    expect(prisma.transactionGroup.findMany).toHaveBeenCalledWith({
      where: { date: { gte: date, lte: undefined }, sentToAccountantAt: expected },
      orderBy: [{ date: 'desc' }, { number: 'desc' }],
    })
  })

  it('transactionGroup finds one by id or by number, not both or neither', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    await run(transactionQueries.transactionGroup, {}, { id: 'g1' }, context)
    expect(prisma.transactionGroup.findUnique).toHaveBeenLastCalledWith({ where: { id: 'g1' } })
    await run(transactionQueries.transactionGroup, {}, { number: 7 }, context)
    expect(prisma.transactionGroup.findUnique).toHaveBeenLastCalledWith({ where: { number: 7 } })
    for (const args of [{}, { id: 'g1', number: 7 }]) {
      await expectGraphQLError(
        run(transactionQueries.transactionGroup, {}, args, context),
        'BAD_USER_INPUT',
      )
    }
  })
})

describe('createTransactionGroup', () => {
  it('locks the ledger, then stores the group with its transactions in order', async () => {
    const prisma = ledgerPrisma()
    await createGroup(prisma, [unitCharge, projectCharge], { reference: '1001' })
    expect(prisma.transactionGroup.create).toHaveBeenCalledWith({
      data: {
        date,
        description: 'January maintenance',
        reference: '1001',
        createdById: undefined,
        transactions: { createMany: { data: [row(unitCharge), row(projectCharge, 1)] } },
      },
    })
    expect(prisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.unit.findMany.mock.invocationCallOrder[0] ?? 0,
    )
  })

  it.each([
    ['no transactions', [], 'A group needs at least one transaction.'],
    ['an amount of 0', [{ ...unitCharge, amountCents: 0 }], 'amountCents must be greater than 0.'],
    ['a charge without a description', [{ ...unitCharge, description: null }], 'needs a descr'],
    ['a charge with a blank one', [{ ...unitCharge, description: ' ' }], 'needs a description'],
    ['a negative amount', [{ ...unitCharge, amountCents: -1 }], 'amountCents must be greater'],
    ['an unknown unit', [{ ...unitCharge, transacteeId: 'u9' }], 'There is no unit with id u9.'],
    [
      'an unknown project',
      [{ ...projectCharge, transacteeId: 'pr9' }],
      'There is no project with id pr9.',
    ],
    [
      'a vendor on a unit',
      [{ ...unitCharge, vendorId: 'v1' }],
      "Only a project's transaction can have a vendor.",
    ],
    [
      'a directive that does not fund the project',
      [{ ...projectCharge, fundingDirectiveId: 'f2' }],
      "fundingDirectiveId must be one of the project's funding directives.",
    ],
    [
      'one bad transaction among good ones',
      [unitCharge, { ...unitCharge, amountCents: 0 }],
      'amountCents must be greater than 0.',
    ],
  ])('rejects %s and stores nothing', async (_case, transactions, message) => {
    const prisma = ledgerPrisma()
    await expectGraphQLError(createGroup(prisma, transactions), 'BAD_USER_INPUT', message)
    expect(prisma.transactionGroup.create).not.toHaveBeenCalled()
  })

  it('rejects an empty description', async () => {
    const prisma = ledgerPrisma()
    await expectGraphQLError(
      createGroup(prisma, [unitCharge], { description: '  ' }),
      'BAD_USER_INPUT',
    )
    expect(prisma.transactionGroup.create).not.toHaveBeenCalled()
  })
})

describe('payments that apply to a charge', () => {
  const payment = { ...projectCharge, kind: 'PAYMENT', appliesToId: 't0' }
  const charge = { id: 't0', ...projectCharge, vendorId: 'v1', fundingDirectiveId: 'f1' }
  const savedRows = (prisma: MockPrisma) =>
    (
      prisma.transactionGroup.create.mock.calls[0]?.[0] as {
        data: { transactions: { createMany: { data: object[] } } }
      }
    ).data.transactions.createMany.data

  it("take the charge's vendor and directive", async () => {
    const prisma = ledgerPrisma({ charges: [charge] })
    await createGroup(prisma, [payment])
    expect(savedRows(prisma)).toEqual([
      row({ ...payment, vendorId: 'v1', fundingDirectiveId: 'f1' }),
    ])
  })

  it('keep the vendor and directive they are given, even null', async () => {
    const prisma = ledgerPrisma({ charges: [charge] })
    await createGroup(prisma, [{ ...payment, vendorId: 'v2', fundingDirectiveId: null }])
    expect(savedRows(prisma)).toEqual([row({ ...payment, vendorId: 'v2' })])
  })

  it.each([
    ['a charge that does not exist', [], payment, 'appliesToId must be a saved charge'],
    [
      "another project's charge",
      [{ ...charge, transacteeId: 'pr2' }],
      payment,
      'appliesToId must be a saved charge',
    ],
    [
      'a charge, from a charge',
      [charge],
      { ...payment, kind: 'CHARGE' },
      'Only a payment can apply',
    ],
  ])('cannot apply to %s', async (_case, charges, input, message) => {
    const prisma = ledgerPrisma({ charges })
    await expectGraphQLError(createGroup(prisma, [input]), 'BAD_USER_INPUT', message)
    expect(prisma.transactionGroup.create).not.toHaveBeenCalled()
  })
})

describe('updateTransactionGroup', () => {
  const update = (prisma: MockPrisma, input: object) =>
    run(transactionMutations.updateTransactionGroup, {}, { id: 'g1', input }, mockContext(prisma))

  it('without transactions, changes only the group', async () => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue(group)
    await update(prisma, { reference: null })
    expect(prisma.transactionGroup.update).toHaveBeenCalledWith({
      where: { id: 'g1' },
      data: { date: undefined, description: undefined, reference: null },
    })
    expect(prisma.transaction.deleteMany).not.toHaveBeenCalled()
  })

  it('with transactions, updates the kept ones, adds the new and removes the rest', async () => {
    const prisma = ledgerPrisma()
    const second = { ...group.transactions[0], id: 't2' }
    prisma.transactionGroup.findUnique.mockResolvedValue({
      ...group,
      transactions: [...group.transactions, second],
    })
    const kept = { ...projectCharge, amountCents: 30000 }
    await update(prisma, { transactions: [{ id: 't1', ...kept }, unitCharge] })
    expect(prisma.transaction.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['t2'] } } })
    expect(prisma.transaction.update).toHaveBeenCalledExactlyOnceWith({
      where: { id: 't1' },
      data: row(kept),
    })
    expect(prisma.transaction.createMany).toHaveBeenCalledWith({
      data: [{ ...row(unitCharge, 1), groupId: 'g1' }],
    })
  })

  it.each(['date', 'description', 'transactions'])('rejects a null %s', async (field) => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue(group)
    await expectGraphQLError(
      update(prisma, { [field]: null }),
      'BAD_USER_INPUT',
      `${field} cannot be null.`,
    )
    expect(prisma.transactionGroup.update).not.toHaveBeenCalled()
  })

  it("rejects another group's transaction id", async () => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue(group)
    await expectGraphQLError(
      update(prisma, { transactions: [{ id: 't9', ...projectCharge }] }),
      'BAD_USER_INPUT',
      'A transaction id must be one of this group',
    )
  })

  it.each([
    ['remove', [unitCharge], 'A charge that has payments cannot be removed.'],
    ['move', [{ id: 't1', ...unitCharge }], 'A charge that has payments cannot change its kind'],
  ])('cannot %s a charge that has payments', async (_case, transactions, message) => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue(group)
    prisma.transaction.count.mockImplementation(
      ({ where }: { where: { appliesToId: { in: string[] } } }) =>
        Promise.resolve(where.appliesToId.in.includes('t1') ? 1 : 0),
    )
    await expectGraphQLError(update(prisma, { transactions }), 'CONFLICT', message)
    expect(prisma.transaction.deleteMany).not.toHaveBeenCalled()
    expect(prisma.transactionGroup.update).not.toHaveBeenCalled()
  })

  it.each([
    ['reversed', { reversedBy: { number: 8 } }],
    ['reversing', { reversesGroupId: 'g0' }],
  ])("cannot change a %s group's transactions", async (_case, state) => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue({ ...group, ...state })
    await expectGraphQLError(update(prisma, { transactions: [unitCharge] }), 'CONFLICT')
    expect(prisma.transactionGroup.update).not.toHaveBeenCalled()
  })
})

describe('a group sent to the accountant', () => {
  it.each([
    ['updateTransactionGroup', { id: 'g1', input: { reference: '2' } }],
    ['deleteTransactionGroup', { id: 'g1' }],
  ] as const)('is locked for %s', async (mutation, args) => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue({ ...group, sentToAccountantAt: date })
    await expectGraphQLError(
      run(transactionMutations[mutation], {}, args, mockContext(prisma)),
      'CONFLICT',
      'Number 7 was sent to the accountant and cannot change.',
    )
    expect(prisma.transactionGroup.update).not.toHaveBeenCalled()
    expect(prisma.transactionGroup.delete).not.toHaveBeenCalled()
  })
})

describe('deleteTransactionGroup', () => {
  const remove = (prisma: MockPrisma) =>
    run(transactionMutations.deleteTransactionGroup, {}, { id: 'g1' }, mockContext(prisma))

  it('deletes by id', async () => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue(group)
    prisma.document.count.mockResolvedValue(0)
    await remove(prisma)
    expect(prisma.transactionGroup.delete).toHaveBeenCalledWith({ where: { id: 'g1' } })
  })

  it('is NOT_FOUND when missing', async () => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue(null)
    await expectGraphQLError(remove(prisma), 'NOT_FOUND')
  })

  it.each([
    ['reversed', { reversedBy: { number: 8 } }, 0, 0, /Number 8 reverses this group/],
    ['paid by another group', {}, 1, 0, /Payments of other groups/],
    ['documented', {}, 0, 1, /documents/],
  ])('is a CONFLICT while %s', async (_case, state, payments, documents, message) => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue({ ...group, ...state })
    prisma.transaction.count.mockResolvedValue(payments)
    prisma.document.count.mockResolvedValue(documents)
    await expectGraphQLError(remove(prisma), 'CONFLICT', message)
    expect(prisma.transactionGroup.delete).not.toHaveBeenCalled()
  })
})

describe('a transaction with documents', () => {
  const withReceipt = () => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue(group)
    prisma.document.count.mockImplementation(({ where }: { where: { resourceType: string } }) =>
      Promise.resolve(where.resourceType === 'TRANSACTION' ? 1 : 0),
    )
    return prisma
  }

  it('cannot be deleted with its group or removed from it', async () => {
    const deleting = withReceipt()
    await expectGraphQLError(
      run(transactionMutations.deleteTransactionGroup, {}, { id: 'g1' }, mockContext(deleting)),
      'CONFLICT',
      /documents/,
    )
    expect(deleting.transactionGroup.delete).not.toHaveBeenCalled()
    const editing = withReceipt()
    await expectGraphQLError(
      run(
        transactionMutations.updateTransactionGroup,
        {},
        { id: 'g1', input: { transactions: [unitCharge] } },
        mockContext(editing),
      ),
      'CONFLICT',
      /documents/,
    )
    expect(editing.transaction.deleteMany).not.toHaveBeenCalled()
    expect(editing.document.count).toHaveBeenCalledWith({
      where: { resourceType: 'TRANSACTION', resourceId: { in: ['t1'] }, deletedAt: null },
    })
  })
})

describe('markTransactionGroupsSent', () => {
  const mark = (prisma: MockPrisma) =>
    run(
      transactionMutations.markTransactionGroupsSent,
      {},
      { ids: ['g1', 'g2', 'g1'] },
      mockContext(prisma),
    )

  it('marks only the ones not sent yet, keeping earlier dates', async () => {
    const prisma = mockPrisma()
    prisma.transactionGroup.count.mockResolvedValue(2)
    await mark(prisma)
    expect(prisma.transactionGroup.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['g1', 'g2'] }, sentToAccountantAt: null },
      data: { sentToAccountantAt: expect.any(Date) as Date },
    })
  })

  it('marks nothing when one is missing', async () => {
    const prisma = mockPrisma()
    prisma.transactionGroup.count.mockResolvedValue(1)
    await expectGraphQLError(mark(prisma), 'NOT_FOUND')
    expect(prisma.transactionGroup.updateMany).not.toHaveBeenCalled()
  })
})

describe('reverseTransactionGroup', () => {
  const reverse = (prisma: MockPrisma) =>
    run(transactionMutations.reverseTransactionGroup, {}, { id: 'g1', date }, mockContext(prisma))

  it('adds a group with the same transactions and negative amounts, even once sent', async () => {
    const prisma = mockPrisma()
    const payment = { ...projectCharge, kind: 'PAYMENT', appliesToId: 't0', method: 'CHECK' }
    prisma.transactionGroup.findUnique.mockResolvedValue({
      ...group,
      sentToAccountantAt: date,
      transactions: [
        { id: 't1', ...row(projectCharge) },
        { id: 't2', ...row(payment, 1) },
      ],
    })
    await reverse(prisma)
    expect(prisma.transactionGroup.create).toHaveBeenCalledWith({
      data: {
        date,
        description: 'Reversal of number 7: Roof bill',
        createdById: undefined,
        reversesGroupId: 'g1',
        transactions: {
          createMany: {
            data: [
              expect.objectContaining({ kind: 'CHARGE', amountCents: -25000, appliesToId: 't1' }),
              expect.objectContaining({
                kind: 'PAYMENT',
                amountCents: -25000,
                appliesToId: 't0',
                method: 'CHECK',
              }),
            ],
          },
        },
      },
    })
  })

  it.each([
    ['already reversed', { reversedBy: { number: 8 } }, 'Number 8 already reverses this group.'],
    ['itself a reversal', { reversesGroupId: 'g0' }, 'A reversal cannot be reversed.'],
  ])('is a CONFLICT when %s', async (_case, state, message) => {
    const prisma = mockPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue({ ...group, ...state })
    await expectGraphQLError(reverse(prisma), 'CONFLICT', message)
    expect(prisma.transactionGroup.create).not.toHaveBeenCalled()
  })
})

describe('Transaction fields', () => {
  const entry = { id: 't1', ...row(unitCharge), group: { ...group, year: 2027, reference: '1001' } }

  it('unit and project load only the one it belongs to', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    await run(Transaction.unit, entry, {}, context)
    await expect(run(Transaction.project, entry, {}, context)).resolves.toBeNull()
    expect(prisma.unit.findUnique).toHaveBeenCalledWith({ where: { id: 'u1' } })
    expect(prisma.project.findUnique).not.toHaveBeenCalled()

    const ofProject = { ...entry, ...projectCharge }
    await run(Transaction.project, ofProject, {}, context)
    await expect(run(Transaction.unit, ofProject, {}, context)).resolves.toBeNull()
    expect(prisma.project.findUnique).toHaveBeenCalledWith({ where: { id: 'pr1' } })
    expect(prisma.unit.findUnique).toHaveBeenCalledOnce()
  })

  it('number, date, year and reference come from the group', async () => {
    const context = mockContext(mockPrisma())
    await expect(run(Transaction.number, entry, {}, context)).resolves.toBe(7)
    await expect(run(Transaction.date, entry, {}, context)).resolves.toBe(date)
    await expect(run(Transaction.year, entry, {}, context)).resolves.toBe(2027)
    await expect(run(Transaction.reference, entry, {}, context)).resolves.toBe('1001')
  })

  it('group is hidden from residents, since it can hold other units', async () => {
    const prisma = mockPrisma()
    await expect(run(Transaction.group, entry, {}, mockContext(prisma))).resolves.toBe(entry.group)
    await expect(
      run(Transaction.group, entry, {}, mockContext(prisma, { access: denyAll() })),
    ).resolves.toBeNull()
  })

  it('person, vendor, fundingDirective and appliesTo are null when not set', async () => {
    const prisma = mockPrisma()
    for (const field of ['person', 'vendor', 'fundingDirective', 'appliesTo'] as const) {
      await expect(run(Transaction[field], entry, {}, mockContext(prisma))).resolves.toBeNull()
    }
    expect(prisma.transaction.findUnique).not.toHaveBeenCalled()
  })

  it('person, vendor, fundingDirective and appliesTo load the linked records when set', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    const linked = {
      ...entry,
      personId: 'p1',
      vendorId: 'v1',
      fundingDirectiveId: 'f1',
      appliesToId: 't0',
    }
    await run(Transaction.person, linked, {}, context)
    await run(Transaction.vendor, linked, {}, context)
    await run(Transaction.fundingDirective, linked, {}, context)
    await run(Transaction.appliesTo, linked, {}, context)
    expect(prisma.person.findUnique).toHaveBeenCalledWith({ where: { id: 'p1' } })
    expect(prisma.vendor.findUnique).toHaveBeenCalledWith({ where: { id: 'v1' } })
    expect(prisma.fundingDirective.findUnique).toHaveBeenCalledWith({ where: { id: 'f1' } })
    expect(prisma.transaction.findUnique).toHaveBeenCalledWith({
      where: { id: 't0' },
      include: withGroup,
    })
  })

  it.each([
    ['nothing yet', [], 0, 9000],
    ['part', [{ kind: 'PAYMENT', amountCents: 4000 }], 4000, 5000],
    ['all', [{ kind: 'PAYMENT', amountCents: 9000 }], 9000, 0],
    [
      'and the payment reversed',
      [
        { kind: 'PAYMENT', amountCents: 9000 },
        { kind: 'PAYMENT', amountCents: -9000 },
      ],
      0,
      9000,
    ],
    ['nothing, but cancelled', [{ kind: 'CHARGE', amountCents: -9000 }], 0, 0],
  ])('a charge paid %s: paidCents and balanceCents', async (_case, applied, paid, balance) => {
    const prisma = mockPrisma()
    mockRelation(prisma.transaction, 'appliedBy', applied)
    const charge = { id: 't1', kind: 'CHARGE', amountCents: 9000, group: { reversesGroupId: null } }
    const context = mockContext(prisma)
    await expect(run(Transaction.paidCents, charge, {}, context)).resolves.toBe(paid)
    await expect(run(Transaction.balanceCents, charge, {}, context)).resolves.toBe(balance)
  })

  it.each([
    ['a payment', { kind: 'PAYMENT', group: { reversesGroupId: null } }],
    ['a reversal', { kind: 'CHARGE', group: { reversesGroupId: 'g0' } }],
  ])('%s has no paidCents or balanceCents', async (_case, transaction) => {
    const context = mockContext(mockPrisma())
    await expect(run(Transaction.paidCents, transaction, {}, context)).resolves.toBeNull()
    await expect(run(Transaction.balanceCents, transaction, {}, context)).resolves.toBeNull()
  })

  it("documents come from the request's batch loader", async () => {
    const documentsByResource = vi.fn().mockResolvedValue([])
    await run(Transaction.documents, entry, {}, mockContext(mockPrisma(), { documentsByResource }))
    expect(documentsByResource).toHaveBeenCalledWith('TRANSACTION', entry.id)
  })

  it('appliedBy lists the payments that apply to this one, newest first', async () => {
    const prisma = mockPrisma()
    const appliedBy = mockRelation(prisma.transaction, 'appliedBy', [{ id: 't2' }])
    await expect(run(Transaction.appliedBy, entry, {}, mockContext(prisma))).resolves.toEqual([
      { id: 't2' },
    ])
    expect(appliedBy).toHaveBeenCalledWith({
      include: withGroup,
      orderBy: [{ group: { date: 'desc' } }, { group: { number: 'desc' } }, { sortOrder: 'asc' }],
    })
  })
})

describe('TransactionGroup fields', () => {
  it('createdBy, reverses and reversedBy load the linked records, or null', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    await expect(run(TransactionGroup.createdBy, group, {}, context)).resolves.toBeNull()
    await expect(run(TransactionGroup.reverses, group, {}, context)).resolves.toBeNull()
    const linked = { ...group, createdById: 'us1', reversesGroupId: 'g0' }
    await run(TransactionGroup.createdBy, linked, {}, context)
    await run(TransactionGroup.reverses, linked, {}, context)
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { id: 'us1' } })
    expect(prisma.transactionGroup.findUnique).toHaveBeenCalledWith({ where: { id: 'g0' } })
    mockRelation(prisma.transactionGroup, 'reversedBy', { id: 'g2' })
    await expect(run(TransactionGroup.reversedBy, group, {}, context)).resolves.toEqual({
      id: 'g2',
    })
  })

  it('transactions are in their own order, with the group', async () => {
    const prisma = mockPrisma()
    const load = mockRelation(prisma.transactionGroup, 'transactions', [{ id: 't1' }])
    await expect(
      run(TransactionGroup.transactions, group, {}, mockContext(prisma)),
    ).resolves.toEqual([{ id: 't1' }])
    expect(load).toHaveBeenCalledWith({ include: withGroup, orderBy: { sortOrder: 'asc' } })
  })

  it('chargedCents and paidCents add up its transactions by kind', async () => {
    const prisma = mockPrisma()
    mockRelation(prisma.transactionGroup, 'transactions', [
      { kind: 'CHARGE', amountCents: 5000 },
      { kind: 'CHARGE', amountCents: 2500 },
      { kind: 'PAYMENT', amountCents: 1000 },
    ])
    const context = mockContext(prisma)
    await expect(run(TransactionGroup.chargedCents, group, {}, context)).resolves.toBe(7500)
    await expect(run(TransactionGroup.paidCents, group, {}, context)).resolves.toBe(1000)
  })

  it("documents come from the request's batch loader", async () => {
    const documentsByResource = vi.fn().mockResolvedValue([])
    await run(
      TransactionGroup.documents,
      group,
      {},
      mockContext(mockPrisma(), { documentsByResource }),
    )
    expect(documentsByResource).toHaveBeenCalledWith('TRANSACTION_GROUP', 'g1')
  })
})
