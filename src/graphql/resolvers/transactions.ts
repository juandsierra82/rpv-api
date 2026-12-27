import type {
  Prisma,
  PrismaClient,
  TransactionGroup as GroupModel,
} from '../../generated/prisma/client.ts'
import { signedAmountCents } from '../../ledger/balance.ts'
import { assertNoPayments, checkTransactions, lockLedger } from '../../ledger/ledgerRules.ts'
import { badUserInput, conflict, forbidden, notFound, notNull } from '../errors.ts'
import type {
  MutationResolvers,
  QueryResolvers,
  TransactionGroupResolvers,
  TransactionResolvers,
} from '../generated/resolvers-types.ts'
import type { TransactionParent } from '../models.ts'
import { requiredText } from '../inputChecks.ts'
import { transactionInclude, transactionOrder } from '../transactionsByTransactee.ts'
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

/** Prisma batches this lookup too: a list of charges loads all their payments at once. */
const appliedTo = async (id: string, prisma: PrismaClient) =>
  (await prisma.transaction.findUnique({ where: { id } }).appliedBy({
    include: transactionInclude,
    orderBy: [...transactionOrder],
  })) ?? []

/** A charge someone owes, not a payment or the negative charge that cancels another. */
const isOwed = ({ kind, group }: TransactionParent) =>
  kind === 'CHARGE' && group.reversesGroupId === null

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
  createTransactionGroup: (_parent, { input }, { prisma, currentUser }) =>
    prisma.$transaction(async (tx) => {
      const description = requiredText(input.description, 'description')
      await lockLedger(tx)
      const { rows } = await checkTransactions(tx, input.transactions)
      return tx.transactionGroup.create({
        data: {
          date: input.date,
          description,
          reference: input.reference,
          createdById: currentUser?.id,
          transactions: { createMany: { data: rows.map((row) => row.data) } },
        },
      })
    }),
  updateTransactionGroup: (_parent, { id, input }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const description = notNull(input.description, 'description')
      const inputs = notNull(input.transactions, 'transactions')
      await lockLedger(tx)
      const group = await findOpenGroup(tx, id)
      if (inputs) {
        if (group.reversesGroupId || group.reversedBy) {
          throw conflict('The transactions of a reversed or reversing group cannot change.')
        }
        const { rows, removedIds } = await checkTransactions(tx, inputs, group.transactions)
        await assertNoTransactionDocuments(tx, removedIds)
        await tx.transaction.deleteMany({ where: { id: { in: removedIds } } })
        for (const row of rows) {
          if (row.id) await tx.transaction.update({ where: { id: row.id }, data: row.data })
        }
        await tx.transaction.createMany({
          data: rows.filter((row) => !row.id).map((row) => ({ ...row.data, groupId: id })),
        })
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
    }),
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
        'Payments of other groups apply to its charges. Delete those first.',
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
                // A cancelled charge points to itself, a cancelled payment to the charge it paid.
                appliesToId: original.kind === 'CHARGE' ? original.id : original.appliesToId,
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
  appliesTo: ({ appliesToId }, _args, { prisma }) =>
    appliesToId
      ? prisma.transaction.findUnique({ where: { id: appliesToId }, include: transactionInclude })
      : null,
  appliedBy: ({ id }, _args, { prisma }) => appliedTo(id, prisma),
  paidCents: async (transaction, _args, { prisma }) =>
    isOwed(transaction)
      ? (await appliedTo(transaction.id, prisma))
          .filter(({ kind }) => kind === 'PAYMENT')
          .reduce((total, { amountCents }) => total + amountCents, 0)
      : null,
  balanceCents: async (transaction, _args, { prisma }) =>
    isOwed(transaction)
      ? (await appliedTo(transaction.id, prisma)).reduce(
          (total, applied) => total + signedAmountCents(applied),
          transaction.amountCents,
        )
      : null,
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
