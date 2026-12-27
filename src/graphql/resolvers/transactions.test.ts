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
const withGroup = { group: { include: { reversedBy: { select: { id: true } } } } }

/** The full row saved for an input: everything not given is null. */
const row = (input: object, sortOrder = 0) => ({
  id: expect.any(String) as string,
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
  ...input,
})

/** A database with unit u1, and project pr1 funded by directive f1. */
function ledgerPrisma({ charges = [] }: { charges?: object[] } = {}) {
  const prisma = mockPrisma()
  prisma.unit.findMany.mockResolvedValue([{ id: 'u1' }])
  prisma.project.findMany.mockResolvedValue([{ id: 'pr1' }])
  prisma.projectFunding.findMany.mockResolvedValue([{ projectId: 'pr1', fundingDirectiveId: 'f1' }])
  prisma.transaction.findMany.mockResolvedValue(charges)
  prisma.paymentMatch.findMany.mockResolvedValue([])
  prisma.paymentMatch.count.mockResolvedValue(0)
  return prisma
}

const invoice = {
  title: 'Invoice 12',
  filePath: '/files/documents/0b6f4f43-3b0e-4f4e-9c1d-1f2a3b4c5d6e/invoice.pdf',
}
const storage = (exists = true) => ({
  createUpload: vi.fn(),
  exists: vi.fn().mockResolvedValue(exists),
  remove: vi.fn(),
})
/** A new project bill needs a document. */
const withDocuments = (input: object) => {
  const { transacteeType, kind, id } = input as Record<string, unknown>
  return transacteeType === 'PROJECT' && kind === 'CHARGE' && !id
    ? { documents: [invoice], ...input }
    : input
}

/** The rows of the group that was created. */
const savedRows = (prisma: MockPrisma) =>
  (
    prisma.transactionGroup.create.mock.calls[0]?.[0] as {
      data: { transactions: { createMany: { data: object[] } } }
    }
  ).data.transactions.createMany.data

const createGroup = (prisma: MockPrisma, transactions: object[], input: object = {}) =>
  run(
    transactionMutations.createTransactionGroup,
    {},
    {
      input: {
        date,
        description: 'January maintenance',
        transactions: transactions.map(withDocuments),
        ...input,
      },
    },
    mockContext(prisma, { fileStorage: storage() }),
  )

const group = {
  id: 'g1',
  number: 7,
  date,
  description: 'Roof bill',
  sentToAccountantAt: null,
  reversesGroupId: null,
  reversedBy: null,
  transactions: [{ ...row(projectCharge), id: 't1' }],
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
  const paid = { ...projectCharge, kind: 'PAYMENT' }
  const payment = { ...paid, appliesToId: 't0' }
  const charge = {
    id: 't0',
    ...projectCharge,
    vendorId: 'v1',
    fundingDirectiveId: 'f1',
    coveringPayments: [] as object[],
  }

  it("take the charge's vendor and directive", async () => {
    const prisma = ledgerPrisma({ charges: [charge] })
    await createGroup(prisma, [payment])
    expect(savedRows(prisma)).toEqual([row({ ...paid, vendorId: 'v1', fundingDirectiveId: 'f1' })])
  })

  it('keep the vendor and directive they are given, even null', async () => {
    const prisma = ledgerPrisma({ charges: [charge] })
    await createGroup(prisma, [{ ...payment, vendorId: 'v2', fundingDirectiveId: null }])
    expect(savedRows(prisma)).toEqual([row({ ...paid, vendorId: 'v2' })])
  })

  it.each([
    ['all of it', 25000, [], [25000]],
    ['only what is still owed; the rest is credit', 25000, [{ amountCents: 20000 }], [5000]],
    ['nothing on a paid charge', 25000, [{ amountCents: 25000 }], []],
    ['two payments in turn', 15000, [], [15000, 10000]],
  ])('cover %s', async (_case, amountCents, coveringPayments, covered) => {
    const prisma = ledgerPrisma({ charges: [{ ...charge, coveringPayments }] })
    const input = { ...payment, amountCents }
    await createGroup(prisma, covered.length === 2 ? [input, input] : [input])
    const ids = savedRows(prisma).map((saved) => (saved as { id: string }).id)
    expect(prisma.paymentMatch.createMany).toHaveBeenCalledWith({
      data: covered.map((cents, index) => ({
        paymentId: ids[index],
        chargeId: 't0',
        amountCents: cents,
      })),
    })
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

describe('setPaymentMatches', () => {
  const open = { reversedBy: null }
  const payment = { id: 'p1', ...projectCharge, kind: 'PAYMENT', group: open }
  const charge = { id: 'c1', ...projectCharge, group: open, coveringPayments: [] as object[] }
  const setMatches = (prisma: MockPrisma, matches: object[]) =>
    run(
      transactionMutations.setPaymentMatches,
      {},
      { paymentId: 'p1', matches },
      mockContext(prisma),
    )
  function matchDb(found: object | null, charges: object[]) {
    const prisma = ledgerPrisma({ charges })
    prisma.transaction.findUnique.mockResolvedValue(found)
    return prisma
  }

  it('locks the ledger, then replaces what the payment covers', async () => {
    const prisma = matchDb(payment, [charge, { ...charge, id: 'c2' }])
    await setMatches(prisma, [
      { chargeId: 'c1', amountCents: 15000 },
      { chargeId: 'c2', amountCents: 10000 },
    ])
    expect(prisma.$executeRaw).toHaveBeenCalledOnce()
    expect(prisma.paymentMatch.deleteMany).toHaveBeenCalledWith({ where: { paymentId: 'p1' } })
    expect(prisma.paymentMatch.createMany).toHaveBeenCalledWith({
      data: [
        { paymentId: 'p1', chargeId: 'c1', amountCents: 15000 },
        { paymentId: 'p1', chargeId: 'c2', amountCents: 10000 },
      ],
    })
  })

  const one = [{ chargeId: 'c1', amountCents: 25000 }]
  it.each([
    ['an unknown payment', null, [charge], one, 'NOT_FOUND', undefined],
    ['a charge as the payment', charge, [charge], one, 'BAD_USER_INPUT', 'must be a payment'],
    [
      'a reversing payment',
      { ...payment, amountCents: -1 },
      [charge],
      one,
      'BAD_USER_INPUT',
      'must be a payment',
    ],
    [
      'a reversed payment',
      { ...payment, group: { reversedBy: { id: 'g2' } } },
      [charge],
      one,
      'CONFLICT',
      'payment was reversed',
    ],
    [
      'a reversed charge',
      payment,
      [{ ...charge, group: { reversedBy: { id: 'g2' } } }],
      one,
      'CONFLICT',
      'charge was reversed',
    ],
    [
      'an amount of 0',
      payment,
      [charge],
      [{ chargeId: 'c1', amountCents: 0 }],
      'BAD_USER_INPUT',
      'greater than 0',
    ],
    [
      'the same charge twice',
      payment,
      [charge],
      [
        { chargeId: 'c1', amountCents: 1 },
        { chargeId: 'c1', amountCents: 2 },
      ],
      'BAD_USER_INPUT',
      'once',
    ],
    [
      'more than the payment',
      payment,
      [charge],
      [{ chargeId: 'c1', amountCents: 25001 }],
      'BAD_USER_INPUT',
      'more than the payment',
    ],
    ['an unknown charge', payment, [], one, 'BAD_USER_INPUT', 'chargeId must be a charge'],
    [
      "another project's charge",
      payment,
      [{ ...charge, transacteeId: 'pr2' }],
      one,
      'BAD_USER_INPUT',
      'chargeId must be a charge',
    ],
    [
      'more than is still owed',
      payment,
      [{ ...charge, coveringPayments: [{ amountCents: 1 }] }],
      one,
      'BAD_USER_INPUT',
      'more than is still owed',
    ],
  ])('refuses %s and changes nothing', async (_case, found, charges, matches, code, message) => {
    const prisma = matchDb(found, charges)
    await expectGraphQLError(setMatches(prisma, matches), code, message)
    expect(prisma.paymentMatch.deleteMany).not.toHaveBeenCalled()
    expect(prisma.paymentMatch.createMany).not.toHaveBeenCalled()
  })
})

describe('documents of new transactions', () => {
  const create = (transactions: object[], fileStorage = storage(), prisma = ledgerPrisma()) => ({
    prisma,
    result: run(
      transactionMutations.createTransactionGroup,
      {},
      { input: { date, description: 'Roof bill', transactions } },
      mockContext(prisma, { fileStorage }),
    ),
  })

  it('are saved with their transaction, as invoices', async () => {
    const { prisma, result } = create([
      { ...projectCharge, documents: [invoice, { ...invoice, title: 'Photos' }] },
      { ...projectCharge, kind: 'PAYMENT' },
    ])
    await result
    const [bill] = savedRows(prisma) as { id: string }[]
    const saved = {
      namespacePrefix: 'invoices',
      kind: 'FILE',
      type: 'INVOICE',
      url: invoice.filePath,
      resourceType: 'TRANSACTION',
      resourceId: bill?.id,
    }
    expect(prisma.document.createMany).toHaveBeenCalledExactlyOnceWith({
      data: [
        { ...saved, title: 'Invoice 12', sortOrder: 0 },
        { ...saved, title: 'Photos', sortOrder: 1 },
      ],
    })
  })

  it('are not needed for payments or unit charges', async () => {
    const { prisma, result } = create([unitCharge, { ...projectCharge, kind: 'PAYMENT' }])
    await result
    expect(prisma.document.createMany).not.toHaveBeenCalled()
  })

  it.each([
    ['a project bill without any', { ...projectCharge }, true, /at least one document/],
    ['an empty list', { ...projectCharge, documents: [] }, true, /at least one document/],
    ['a file not uploaded', { ...projectCharge, documents: [invoice] }, false, /not been uploaded/],
    [
      'an outside link',
      { ...projectCharge, documents: [{ ...invoice, filePath: 'https://example.com/a.pdf' }] },
      true,
      /filePath from createDocumentUpload/,
    ],
    [
      'a kept transaction',
      { ...projectCharge, id: 't1', documents: [invoice] },
      true,
      /createDocument/,
    ],
    [
      'more than 100',
      { ...projectCharge, documents: Array.from({ length: 101 }, () => invoice) },
      true,
      /at most 100/,
    ],
  ])('refuses %s, and saves nothing', async (_case, input, exists, message) => {
    const { prisma, result } = create([input], storage(exists))
    await expectGraphQLError(result, 'BAD_USER_INPUT', message)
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
      data: { ...row(kept), id: 't1' },
    })
    expect(prisma.transaction.createMany).toHaveBeenCalledWith({
      data: [{ ...row(unitCharge, 1), groupId: 'g1' }],
    })
  })

  it.each([
    ['without', [], false],
    ['with', [{ resourceId: 't1' }], true],
  ])('a payment %s a document becoming a bill', async (_case, documents, isAllowed) => {
    const prisma = ledgerPrisma()
    const payment = { ...row({ ...projectCharge, kind: 'PAYMENT' }), id: 't1' }
    prisma.transactionGroup.findUnique.mockResolvedValue({ ...group, transactions: [payment] })
    prisma.document.findMany.mockResolvedValue(documents)
    const result = update(prisma, { transactions: [{ id: 't1', ...projectCharge }] })
    if (isAllowed) await result
    else await expectGraphQLError(result, 'BAD_USER_INPUT', /at least one document/)
    expect(prisma.transaction.update).toHaveBeenCalledTimes(isAllowed ? 1 : 0)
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
    ['move', [{ id: 't1', ...unitCharge }], 'A matched charge or payment cannot change its kind'],
    [
      'lower below what was paid',
      [{ id: 't1', ...projectCharge, amountCents: 8999 }],
      'cannot be less than what is already matched',
    ],
  ])('cannot %s a charge that has payments', async (_case, transactions, message) => {
    const prisma = ledgerPrisma()
    prisma.transactionGroup.findUnique.mockResolvedValue(group)
    prisma.paymentMatch.count.mockImplementation(
      ({ where }: { where: { chargeId: { in: string[] } } }) =>
        Promise.resolve(where.chargeId.in.includes('t1') ? 1 : 0),
    )
    prisma.paymentMatch.findMany.mockResolvedValue([
      { paymentId: 't9', chargeId: 't1', amountCents: 9000 },
    ])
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
    prisma.paymentMatch.count.mockResolvedValue(payments)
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
    const payment = { ...projectCharge, kind: 'PAYMENT', method: 'CHECK' }
    prisma.transactionGroup.findUnique.mockResolvedValue({
      ...group,
      sentToAccountantAt: date,
      transactions: [
        { ...row(projectCharge), id: 't1' },
        { ...row(payment, 1), id: 't2' },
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
              expect.objectContaining({ kind: 'CHARGE', amountCents: -25000 }),
              expect.objectContaining({
                kind: 'PAYMENT',
                amountCents: -25000,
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
  const entry = { ...row(unitCharge), id: 't1', group: { ...group, year: 2027, reference: '1001' } }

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

  it('person, vendor and fundingDirective are null when not set', async () => {
    const prisma = mockPrisma()
    for (const field of ['person', 'vendor', 'fundingDirective'] as const) {
      await expect(run(Transaction[field], entry, {}, mockContext(prisma))).resolves.toBeNull()
    }
    expect(prisma.transaction.findUnique).not.toHaveBeenCalled()
  })

  it('person, vendor and fundingDirective load the linked records when set', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    const linked = {
      ...entry,
      personId: 'p1',
      vendorId: 'v1',
      fundingDirectiveId: 'f1',
    }
    await run(Transaction.person, linked, {}, context)
    await run(Transaction.vendor, linked, {}, context)
    await run(Transaction.fundingDirective, linked, {}, context)
    expect(prisma.person.findUnique).toHaveBeenCalledWith({ where: { id: 'p1' } })
    expect(prisma.vendor.findUnique).toHaveBeenCalledWith({ where: { id: 'v1' } })
    expect(prisma.fundingDirective.findUnique).toHaveBeenCalledWith({ where: { id: 'f1' } })
  })

  const current = { reversesGroupId: null, reversedBy: null }
  const reversed = { ...current, reversedBy: { id: 'g2' } }
  const amounts = async (transaction: object, relation: string, matched: number[]) => {
    const prisma = mockPrisma()
    mockRelation(
      prisma.transaction,
      relation,
      matched.map((amountCents) => ({ amountCents })),
    )
    const context = mockContext(prisma)
    return Promise.all(
      (['paidCents', 'balanceCents', 'unmatchedCents'] as const).map((field) =>
        run(Transaction[field], transaction, {}, context),
      ),
    )
  }

  it.each([
    ['not paid', current, [], 0, 9000],
    ['paid in part', current, [4000], 4000, 5000],
    ['paid by two payments', current, [4000, 5000], 9000, 0],
    ['reversed', reversed, [], 0, 0],
  ])('a charge %s: paidCents and balanceCents', async (_case, group, matched, paid, balance) => {
    const charge = { id: 't1', kind: 'CHARGE', amountCents: 9000, group }
    expect(await amounts(charge, 'coveringPayments', matched)).toEqual([paid, balance, null])
  })

  it.each([
    ['not matched', current, [], 9000],
    ['split over two charges', current, [4000, 3000], 2000],
    ['reversed', reversed, [], 0],
  ])('a payment %s: unmatchedCents', async (_case, group, matched, left) => {
    const payment = { id: 't1', kind: 'PAYMENT', amountCents: 9000, group }
    expect(await amounts(payment, 'coveredCharges', matched)).toEqual([null, null, left])
  })

  it.each(['CHARGE', 'PAYMENT'])('a reversing %s has none of them', async (kind) => {
    const transaction = { kind, amountCents: -9000, group: { ...current, reversesGroupId: 'g0' } }
    expect(await amounts(transaction, 'coveredCharges', [])).toEqual([null, null, null])
  })

  it("documents come from the request's batch loader", async () => {
    const documentsByResource = vi.fn().mockResolvedValue([])
    await run(Transaction.documents, entry, {}, mockContext(mockPrisma(), { documentsByResource }))
    expect(documentsByResource).toHaveBeenCalledWith('TRANSACTION', entry.id)
  })

  it.each([
    ['PAYMENT', 'coveredCharges', 'charge'],
    ['CHARGE', 'coveringPayments', 'payment'],
  ])('matches of a %s come with both sides, oldest first', async (kind, relation, side) => {
    const prisma = mockPrisma()
    const load = mockRelation(prisma.transaction, relation, [{ id: 'm1' }])
    await expect(
      run(Transaction.matches, { ...entry, kind }, {}, mockContext(prisma)),
    ).resolves.toEqual([{ id: 'm1' }])
    expect(load).toHaveBeenCalledWith({
      include: { payment: { include: withGroup }, charge: { include: withGroup } },
      orderBy: [{ [side]: { group: { date: 'asc' } } }, { [side]: { group: { number: 'asc' } } }],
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
