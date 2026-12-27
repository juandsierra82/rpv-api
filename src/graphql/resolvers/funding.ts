import { lockLedger } from '../../ledger/ledgerRules.ts'
import { badUserInput, conflict, notFound, notNull } from '../errors.ts'
import type {
  FundingDirectiveResolvers,
  MutationResolvers,
  QueryResolvers,
} from '../generated/resolvers-types.ts'
import { requiredText } from '../inputChecks.ts'
import { transactionInclude, transactionOrder } from '../transactionsByTransactee.ts'

function checkAmount(amountCents: number | undefined): number | undefined {
  if (amountCents !== undefined && amountCents <= 0) {
    throw badUserInput('amountCents must be greater than 0.')
  }
  return amountCents
}

export const fundingQueries: QueryResolvers = {
  fundingDirectives: (_parent, _args, { prisma }) =>
    prisma.fundingDirective.findMany({ orderBy: { name: 'asc' } }),
  fundingDirective: (_parent, { id }, { prisma }) =>
    prisma.fundingDirective.findUnique({ where: { id } }),
}

export const fundingMutations: MutationResolvers = {
  createFundingDirective: (_parent, { input }, { prisma }) => {
    checkAmount(input.amountCents)
    return prisma.fundingDirective.create({
      data: { ...input, name: requiredText(input.name, 'name') },
    })
  },
  updateFundingDirective: (_parent, { id, input }, { prisma }) => {
    const name = notNull(input.name, 'name')
    return prisma.fundingDirective.update({
      where: { id },
      data: {
        name: name === undefined ? undefined : requiredText(name, 'name'),
        amountCents: checkAmount(notNull(input.amountCents, 'amountCents')),
        description: input.description,
      },
    })
  },
  deleteFundingDirective: (_parent, { id }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      await lockLedger(tx)
      if ((await tx.transaction.count({ where: { fundingDirectiveId: id } })) > 0) {
        throw conflict('This funding directive has transactions. Move or delete them first.')
      }
      return tx.fundingDirective.delete({ where: { id } })
    }),
  setProjectFunding: (_parent, { projectId, fundingDirectiveIds }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const ids = [...new Set(fundingDirectiveIds)]
      await lockLedger(tx)
      const project = await tx.project.findUnique({ where: { id: projectId } })
      if (!project) throw notFound()
      if ((await tx.fundingDirective.count({ where: { id: { in: ids } } })) < ids.length) {
        throw badUserInput('There is no funding directive with one of these ids.')
      }
      const used = await tx.transaction.findFirst({
        where: {
          transacteeType: 'PROJECT',
          transacteeId: projectId,
          fundingDirectiveId: { not: null, notIn: ids },
        },
        include: { fundingDirective: true },
      })
      if (used?.fundingDirective) {
        throw conflict(`The project has transactions paid from "${used.fundingDirective.name}".`)
      }
      await tx.projectFunding.deleteMany({
        where: { projectId, fundingDirectiveId: { notIn: ids } },
      })
      await tx.projectFunding.createMany({
        data: ids.map((fundingDirectiveId) => ({ projectId, fundingDirectiveId })),
        skipDuplicates: true,
      })
      return project
    }),
}

export const FundingDirective: FundingDirectiveResolvers = {
  projects: async (directive, _args, { prisma }) =>
    (
      (await prisma.fundingDirective.findUnique({ where: { id: directive.id } }).projects({
        include: { project: true },
        orderBy: { project: { name: 'asc' } },
      })) ?? []
    ).map((link) => link.project),
  transactions: async (directive, { year, kind }, { prisma, access }) => {
    const transactions =
      (await prisma.fundingDirective.findUnique({ where: { id: directive.id } }).transactions({
        where: { kind: kind ?? undefined, group: { year: year ?? undefined } },
        include: transactionInclude,
        orderBy: [...transactionOrder],
      })) ?? []
    const readable = await Promise.all(
      transactions.map(async ({ transacteeType, transacteeId }) =>
        transacteeType === 'PROJECT' ? true : access.canReadUnit(transacteeId),
      ),
    )
    return transactions.filter((_transaction, index) => readable[index])
  },
}
