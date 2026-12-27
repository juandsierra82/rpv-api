import type {
  Prisma,
  PrismaClient,
  TransacteeType,
  TransactionKind,
} from '../generated/prisma/client.ts'
import { createBatchLoader } from './batchLoader.ts'
import type { TransactionParent } from './models.ts'

export type TransactionsByTransactee = (
  type: TransacteeType,
  id: string,
) => Promise<TransactionParent[]>

/** A transaction's number, date and reference are on its group, so it's always loaded with it, and whether it was reversed. */
export const transactionInclude = {
  group: { include: { reversedBy: { select: { id: true } } } },
} as const satisfies Prisma.TransactionInclude

/** The filters every `transactions` field has, for lists that are already loaded. */
export const matchesFilters = (
  transaction: TransactionParent,
  { year, kind }: { year?: number | null; kind?: TransactionKind | null },
) => (year == null || transaction.group.year === year) && (!kind || transaction.kind === kind)

/** Newest first; within a group in its own order. */
export const transactionOrder = [
  { group: { date: 'desc' } },
  { group: { number: 'desc' } },
  { sortOrder: 'asc' },
] as const satisfies Prisma.TransactionOrderByWithRelationInput[]

/** Transactions point to a unit or project without a Prisma relation, so Prisma can't batch these. */
export function createTransactionsByTransactee(prisma: PrismaClient): TransactionsByTransactee {
  const loaderFor = (transacteeType: TransacteeType) =>
    createBatchLoader(
      (ids) =>
        prisma.transaction.findMany({
          where: { transacteeType, transacteeId: { in: ids } },
          include: transactionInclude,
          orderBy: [...transactionOrder],
        }),
      (transaction) => transaction.transacteeId,
    )
  const loaders = { UNIT: loaderFor('UNIT'), PROJECT: loaderFor('PROJECT') }
  return (type, id) => loaders[type](id)
}
