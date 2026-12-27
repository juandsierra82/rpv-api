import type {
  Prisma,
  PrismaClient,
  TransactionGroup as GroupModel,
} from '../../generated/prisma/client.ts'
import { signedAmountCents } from '../../ledger/balance.ts'
import { assertNoPayments, checkTransactions, lockLedger } from '../../ledger/ledgerRules.ts'
import {
  assertNewBillsHaveDocuments,
  checkTransactionDocuments,
  createTransactionDocuments,
} from '../../ledger/transactionDocuments.ts'
import { matchToCharges, replaceMatches } from '../../ledger/paymentMatches.ts'
import { badUserInput, conflict, forbidden, notFound, notNull } from '../errors.ts'
import type {
  MutationResolvers,
  QueryResolvers,
  TransactionGroupResolvers,
  TransactionResolvers,
} from '../generated/resolvers-types.ts'
import type { TransactionParent } from '../models.ts'
import { requiredText } from '../inputChecks.ts'
import { transactionInclude } from '../transactionsByTransactee.ts'
import { assertNoDocuments, withStatus } from './documents.ts'
import { hasTags, tagList, toTags } from './tags.ts'

/** Loads a group that can still change, with its transactions. */
async function findOpenGroup(tx: Prisma.TransactionClient, id: string) {
  const group = await tx.transactionGroup.findUnique({
    where: { id },
    include: { transactions: true, reversedBy: true },
  })
  if (!group) throw notFound()
  if (group.sentToAccountantAt) {
    throw conflict(
      `Number ${group.number} was sent to the accountant and cannot change. Reverse it instead.`,
    )
  }
  return group
}

/** CONFLICT when one of these transactions still has documents, e.g. its receipt. */
async function assertNoTransactionDocuments(tx: Prisma.TransactionClient, ids: string[]) {
  if (ids.length === 0) return
  const documents = await tx.document.count({
    where: { resourceType: 'TRANSACTION', resourceId: { in: ids }, deletedAt: null },
  })
  if (documents > 0) {
    throw conflict('A transaction with documents cannot be removed. Delete or move them first.')
  }
}

/** Prisma batches this lookup, so a list of groups loads all its transactions at once. */
const transactionsOf = async (group: GroupModel, prisma: PrismaClient) =>
  (await prisma.transactionGroup.findUnique({ where: { id: group.id } }).transactions({
    include: transactionInclude,
    orderBy: { sortOrder: 'asc' },
  })) ?? []

async function totalOf(group: GroupModel, kind: 'CHARGE' | 'PAYMENT', prisma: PrismaClient) {
  return (await transactionsOf(group, prisma))
    .filter((transaction) => transaction.kind === kind)
    .reduce((total, { amountCents }) => total + amountCents, 0)
}

const matchInclude = {
  payment: { include: transactionInclude },
  charge: { include: transactionInclude },
} as const satisfies Prisma.PaymentMatchInclude

/** Prisma batches these lookups too: a list of transactions loads all its matches at once. */
const matchesOf = async ({ id, kind }: TransactionParent, prisma: PrismaClient) => {
  const transaction = prisma.transaction.findUnique({ where: { id } })
  const matches =
    kind === 'PAYMENT'
      ? transaction.coveredCharges({
          include: matchInclude,
          orderBy: [
            { charge: { group: { date: 'asc' } } },
            { charge: { group: { number: 'asc' } } },
          ],
        })
      : transaction.coveringPayments({
          include: matchInclude,
          orderBy: [
            { payment: { group: { date: 'asc' } } },
            { payment: { group: { number: 'asc' } } },
          ],
        })
  return (await matches) ?? []
}

const matchedCents = async (transaction: TransactionParent, prisma: PrismaClient) =>
  (await matchesOf(transaction, prisma)).reduce((total, match) => total + match.amountCents, 0)

/** What isn't matched yet: owed on a charge, credit on a payment. Nothing once reversed. */
const unmatchedCents = async (transaction: TransactionParent, prisma: PrismaClient) =>
  transaction.group.reversedBy
    ? 0
    : transaction.amountCents - (await matchedCents(transaction, prisma))

/** Of this kind, and not in a group that cancels another. */
const isOwn = ({ kind, group }: TransactionParent, wanted: TransactionParent['kind']) =>
  kind === wanted && group.reversesGroupId === null

export const transactionQueries: QueryResolvers = {
  transaction: async (_parent, { id }, { prisma, access }) => {
    const transaction = await prisma.transaction.findUnique({
      where: { id },
      include: transactionInclude,
    })
    if (
      transaction?.transacteeType === 'UNIT' &&
      !(await access.canReadUnit(transaction.transacteeId))
    ) {
      throw forbidden("You can only see your own unit's ledger.")
    }
    return transaction
  },
  transactionGroups: (_parent, { from, to, sent, tagIds }, { prisma, access }) => {
    access.requireAdmin()
    return prisma.transactionGroup.findMany({
      where: {
        date: { gte: from ?? undefined, lte: to ?? undefined },
        sentToAccountantAt: sent == null ? undefined : sent ? { not: null } : null,
        transactions: tagIds?.length ? { some: hasTags(tagIds) } : undefined,
      },
      orderBy: [{ date: 'desc' }, { number: 'desc' }],
    })
  },
  transactionGroup: (_parent, { id, number }, { prisma, access }) => {
    access.requireAdmin()
    if (id && number == null) return prisma.transactionGroup.findUnique({ where: { id } })
    if (number != null && !id) return prisma.transactionGroup.findUnique({ where: { number } })
    throw badUserInput('Give either id or number.')
  },
}

export const transactionMutations: MutationResolvers = {
  setPaymentMatches: (_parent, { paymentId, matches }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      await replaceMatches(tx, paymentId, matches)
      return tx.transaction.findUniqueOrThrow({
        where: { id: paymentId },
        include: transactionInclude,
      })
    }),
  createTransactionGroup: async (_parent, { input }, { prisma, currentUser, fileStorage }) => {
    await checkTransactionDocuments(input.transactions, fileStorage)
    return prisma.$transaction(async (tx) => {
      const description = requiredText(input.description, 'description')
      await lockLedger(tx)
      const { rows, payments } = await checkTransactions(tx, input.transactions)
      const group = await tx.transactionGroup.create({
        data: {
          date: input.date,
          description,
          reference: input.reference,
          createdById: currentUser?.id,
          transactions: { createMany: { data: rows.map((row) => row.data) } },
        },
      })
      await matchToCharges(tx, payments)
      await createTransactionDocuments(
        tx,
        input.transactions,
        rows.map((row) => row.data.id),
      )
      return group
    })
  },
  updateTransactionGroup: async (_parent, { id, input }, { prisma, fileStorage }) => {
    await checkTransactionDocuments(input.transactions ?? [], fileStorage)
    return prisma.$transaction(async (tx) => {
      const description = notNull(input.description, 'description')
      const inputs = notNull(input.transactions, 'transactions')
      await lockLedger(tx)
      const group = await findOpenGroup(tx, id)
      if (inputs) {
        if (group.reversesGroupId || group.reversedBy) {
          throw conflict('The transactions of a reversed or reversing group cannot change.')
        }
        const { rows, removedIds, rematchedIds, payments } = await checkTransactions(
          tx,
          inputs,
          group.transactions,
        )
        await assertNoTransactionDocuments(tx, removedIds)
        await assertNewBillsHaveDocuments(tx, inputs, group.transactions)
        await tx.paymentMatch.deleteMany({ where: { paymentId: { in: rematchedIds } } })
        await tx.transaction.deleteMany({ where: { id: { in: removedIds } } })
        for (const { isNew, data } of rows) {
          if (!isNew) await tx.transaction.update({ where: { id: data.id }, data })
        }
        await tx.transaction.createMany({
          data: rows.filter((row) => row.isNew).map((row) => ({ ...row.data, groupId: id })),
        })
        await matchToCharges(tx, payments)
        await createTransactionDocuments(
          tx,
          inputs,
          rows.map((row) => row.data.id),
        )
      }
      return tx.transactionGroup.update({
        where: { id },
        data: {
          date: notNull(input.date, 'date'),
          description:
            description === undefined ? undefined : requiredText(description, 'description'),
          reference: input.reference,
        },
      })
    })
  },
  deleteTransactionGroup: (_parent, { id }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      await lockLedger(tx)
      const { reversedBy, transactions, ...group } = await findOpenGroup(tx, id)
      if (reversedBy) {
        throw conflict(`Number ${reversedBy.number} reverses this group. Delete that one first.`)
      }
      await assertNoPayments(
        tx,
        transactions.map((transaction) => transaction.id),
        'Payments of other groups cover its charges. Delete or rematch those first.',
      )
      await assertNoDocuments(tx, 'TRANSACTION_GROUP', id)
      await assertNoTransactionDocuments(
        tx,
        transactions.map((transaction) => transaction.id),
      )
      await tx.transactionGroup.delete({ where: { id } })
      return group
    }),
  markTransactionGroupsSent: (_parent, { ids }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const where = { id: { in: [...new Set(ids)] } }
      await lockLedger(tx)
      if ((await tx.transactionGroup.count({ where })) < where.id.in.length) throw notFound()
      await tx.transactionGroup.updateMany({
        where: { ...where, sentToAccountantAt: null },
        data: { sentToAccountantAt: new Date() },
      })
      return tx.transactionGroup.findMany({ where, orderBy: { number: 'asc' } })
    }),
  reverseTransactionGroup: (_parent, { id, date, description }, { prisma, currentUser }) =>
    prisma.$transaction(async (tx) => {
      await lockLedger(tx)
      const group = await tx.transactionGroup.findUnique({
        where: { id },
        include: { transactions: true, reversedBy: true },
      })
      if (!group) throw notFound()
      if (group.reversesGroupId) throw conflict('A reversal cannot be reversed.')
      if (group.reversedBy) {
        throw conflict(`Number ${group.reversedBy.number} already reverses this group.`)
      }
      return tx.transactionGroup.create({
        data: {
          date,
          description:
            description == null
              ? `Reversal of number ${group.number}: ${group.description}`
              : requiredText(description, 'description'),
          createdById: currentUser?.id,
          reversesGroupId: id,
          transactions: {
            createMany: {
              data: group.transactions.map((original) => ({
                sortOrder: original.sortOrder,
                transacteeType: original.transacteeType,
                transacteeId: original.transacteeId,
                kind: original.kind,
                category: original.category,
                amountCents: -original.amountCents,
                vendorId: original.vendorId,
                fundingDirectiveId: original.fundingDirectiveId,
                description: original.description,
                personId: original.personId,
                paidBy: original.paidBy,
                method: original.method,
              })),
            },
          },
        },
      })
    }),
}

export const Transaction: TransactionResolvers = {
  documents: async (transaction, { filterByStatus }, { documentsByResource }) =>
    withStatus(await documentsByResource('TRANSACTION', transaction.id), filterByStatus),
  tags: async (transaction, _args, { prisma }) =>
    toTags(
      await prisma.transaction.findUnique({ where: { id: transaction.id } }).taggings(tagList),
    ),
  unit: (transaction, _args, { prisma }) =>
    transaction.transacteeType === 'UNIT'
      ? prisma.unit.findUnique({ where: { id: transaction.transacteeId } })
      : null,
  project: (transaction, _args, { prisma }) =>
    transaction.transacteeType === 'PROJECT'
      ? prisma.project.findUnique({ where: { id: transaction.transacteeId } })
      : null,
  number: ({ group }) => group.number,
  date: ({ group }) => group.date,
  year: ({ group }) => group.year,
  reference: ({ group }) => group.reference,
  group: ({ group }, _args, { access }) => (access.readsEverything ? group : null),
  signedAmountCents: (transaction) => signedAmountCents(transaction),
  vendor: ({ vendorId }, _args, { prisma }) =>
    vendorId ? prisma.vendor.findUnique({ where: { id: vendorId } }) : null,
  fundingDirective: ({ fundingDirectiveId }, _args, { prisma }) =>
    fundingDirectiveId
      ? prisma.fundingDirective.findUnique({ where: { id: fundingDirectiveId } })
      : null,
  person: ({ personId }, _args, { prisma }) =>
    personId ? prisma.person.findUnique({ where: { id: personId } }) : null,
  matches: (transaction, _args, { prisma }) => matchesOf(transaction, prisma),
  paidCents: (transaction, _args, { prisma }) =>
    isOwn(transaction, 'CHARGE') ? matchedCents(transaction, prisma) : null,
  balanceCents: (transaction, _args, { prisma }) =>
    isOwn(transaction, 'CHARGE') ? unmatchedCents(transaction, prisma) : null,
  unmatchedCents: (transaction, _args, { prisma }) =>
    isOwn(transaction, 'PAYMENT') ? unmatchedCents(transaction, prisma) : null,
}

export const TransactionGroup: TransactionGroupResolvers = {
  chargedCents: (group, _args, { prisma }) => totalOf(group, 'CHARGE', prisma),
  paidCents: (group, _args, { prisma }) => totalOf(group, 'PAYMENT', prisma),
  transactions: (group, _args, { prisma }) => transactionsOf(group, prisma),
  createdBy: ({ createdById }, _args, { prisma }) =>
    createdById ? prisma.user.findUnique({ where: { id: createdById } }) : null,
  reverses: ({ reversesGroupId }, _args, { prisma }) =>
    reversesGroupId ? prisma.transactionGroup.findUnique({ where: { id: reversesGroupId } }) : null,
  reversedBy: (group, _args, { prisma }) =>
    prisma.transactionGroup.findUnique({ where: { id: group.id } }).reversedBy(),
  documents: async (group, { filterByStatus }, { documentsByResource }) =>
    withStatus(await documentsByResource('TRANSACTION_GROUP', group.id), filterByStatus),
}
