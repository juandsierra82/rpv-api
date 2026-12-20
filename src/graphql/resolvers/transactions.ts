import { signedAmountCents } from '../../ledger/balance.ts'
import type { PrismaClient } from '../../generated/prisma/client.ts'
import type {
  MutationResolvers,
  QueryResolvers,
  UnitTransactionResolvers,
} from '../generated/resolvers-types.ts'
import { badUserInput, forbidden, notNull } from '../errors.ts'

function checkAmount(amountCents: number | null | undefined): void {
  if (amountCents != null && amountCents <= 0) {
    throw badUserInput('amountCents must be greater than 0.')
  }
}

async function checkAppliesTo(
  prisma: PrismaClient,
  appliesToId: string | null | undefined,
  unitId: string,
  id?: string,
): Promise<void> {
  if (appliesToId == null) return
  if (appliesToId === id) throw badUserInput('An entry cannot apply to itself.')
  const target = await prisma.unitTransaction.findUnique({
    where: { id: appliesToId },
    select: { unitId: true },
  })
  if (!target) throw badUserInput('appliesToId does not match an existing entry.')
  if (target.unitId !== unitId) {
    throw badUserInput('An entry can only apply to an entry of the same unit.')
  }
}

export const transactionQueries: QueryResolvers = {
  unitTransaction: async (_parent, { id }, { prisma, access }) => {
    const entry = await prisma.unitTransaction.findUnique({ where: { id } })
    if (entry && !(await access.canReadUnit(entry.unitId))) {
      throw forbidden("You can only see your own unit's ledger.")
    }
    return entry
  },
}

export const transactionMutations: MutationResolvers = {
  createUnitTransaction: async (_parent, { input }, { prisma }) => {
    checkAmount(input.amountCents)
    await checkAppliesTo(prisma, input.appliesToId, input.unitId)
    return prisma.unitTransaction.create({ data: input })
  },
  updateUnitTransaction: async (_parent, { id, input }, { prisma }) => {
    checkAmount(input.amountCents)
    const { unitId } = await prisma.unitTransaction.findUniqueOrThrow({
      where: { id },
      select: { unitId: true },
    })
    await checkAppliesTo(prisma, input.appliesToId, unitId, id)
    return prisma.unitTransaction.update({
      where: { id },
      data: {
        ...input,
        kind: notNull(input.kind, 'kind'),
        amountCents: notNull(input.amountCents, 'amountCents'),
        date: notNull(input.date, 'date'),
      },
    })
  },
  deleteUnitTransaction: (_parent, { id }, { prisma }) =>
    prisma.unitTransaction.delete({ where: { id } }),
}

export const UnitTransaction: UnitTransactionResolvers = {
  signedAmountCents: (entry) => signedAmountCents(entry),
  unit: (entry, _args, { prisma }) =>
    prisma.unit.findUniqueOrThrow({ where: { id: entry.unitId } }),
  person: (entry, _args, { prisma }) =>
    entry.personId ? prisma.person.findUnique({ where: { id: entry.personId } }) : null,
  appliesTo: (entry, _args, { prisma }) =>
    entry.appliesToId
      ? prisma.unitTransaction.findUnique({ where: { id: entry.appliesToId } })
      : null,
  appliedBy: async (entry, _args, { prisma }) =>
    (await prisma.unitTransaction
      .findUnique({ where: { id: entry.id } })
      .appliedBy({ orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] })) ?? [],
}
