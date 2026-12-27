import type { Prisma, Transaction } from '../generated/prisma/client.ts'
import { badUserInput, conflict } from '../graphql/errors.ts'
import type { TransactionInput } from '../graphql/generated/resolvers-types.ts'

type Tx = Prisma.TransactionClient

/**
 * One ledger change at a time, until the transaction ends. Without it, two admins could each pass a
 * check the other's change breaks. The database triggers check the same rules again.
 */
export const lockLedger = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(7180001)`

const isSameTransactee = (
  a: Pick<Transaction, 'transacteeType' | 'transacteeId'>,
  b: Pick<Transaction, 'transacteeType' | 'transacteeId'>,
) => a.transacteeType === b.transacteeType && a.transacteeId === b.transacteeId

/** CONFLICT when a transaction outside `ids` applies to one of them, e.g. another check's payment. */
export async function assertNoPayments(tx: Tx, ids: string[], message: string) {
  const payments = await tx.transaction.count({
    where: { appliesToId: { in: ids }, id: { notIn: ids } },
  })
  if (payments > 0) throw conflict(message)
}

/**
 * Checks a group's transactions and turns them into rows, in order. `current` are the ones the group
 * has now. The same few queries however many transactions there are.
 */
export async function checkTransactions(
  tx: Tx,
  inputs: TransactionInput[],
  current: Transaction[] = [],
) {
  if (inputs.length === 0) throw badUserInput('A group needs at least one transaction.')

  const currentById = new Map(current.map((transaction) => [transaction.id, transaction]))
  const keptIds = inputs.flatMap(({ id }) => (id ? [id] : []))
  if (new Set(keptIds).size < keptIds.length || keptIds.some((id) => !currentById.has(id))) {
    throw badUserInput('A transaction id must be one of this group, listed once.')
  }
  const removedIds = [...currentById.keys()].filter((id) => !keptIds.includes(id))
  await assertNoPayments(
    tx,
    removedIds,
    'A charge that has payments cannot be removed. Remove its payments first.',
  )
  const changedIds = inputs.flatMap((input) => {
    const before = input.id ? currentById.get(input.id) : undefined
    return before && (before.kind !== input.kind || !isSameTransactee(before, input))
      ? [before.id]
      : []
  })
  const paidChanged = await tx.transaction.count({ where: { appliesToId: { in: changedIds } } })
  if (paidChanged > 0) {
    throw conflict('A charge that has payments cannot change its kind, unit or project.')
  }

  const idsOf = (type: TransactionInput['transacteeType']) =>
    inputs.flatMap((input) => (input.transacteeType === type ? [input.transacteeId] : []))
  const projectIds = idsOf('PROJECT')
  const unusableIds = [...removedIds, ...changedIds]
  const chargeIds = inputs.flatMap(({ appliesToId }) =>
    appliesToId && !unusableIds.includes(appliesToId) ? [appliesToId] : [],
  )
  const [units, projects, charges, funding] = await Promise.all([
    tx.unit.findMany({ where: { id: { in: idsOf('UNIT') } }, select: { id: true } }),
    tx.project.findMany({ where: { id: { in: projectIds } }, select: { id: true } }),
    tx.transaction.findMany({
      where: { id: { in: chargeIds }, kind: 'CHARGE', amountCents: { gt: 0 } },
    }),
    tx.projectFunding.findMany({ where: { projectId: { in: projectIds } } }),
  ])
  const transacteeIds = {
    UNIT: new Set(units.map(({ id }) => id)),
    PROJECT: new Set(projects.map(({ id }) => id)),
  }

  const rows = inputs.map((input, sortOrder) => {
    const { transacteeType, transacteeId, kind, amountCents, appliesToId } = input
    if (!transacteeIds[transacteeType].has(transacteeId)) {
      throw badUserInput(`There is no ${transacteeType.toLowerCase()} with id ${transacteeId}.`)
    }
    if (amountCents <= 0) throw badUserInput('amountCents must be greater than 0.')
    const description = input.description?.trim() ?? ''
    if (kind === 'CHARGE' && !description) {
      throw badUserInput('A charge needs a description: what it is for.')
    }

    const charge = charges.find(({ id }) => id === appliesToId)
    if (appliesToId) {
      if (kind !== 'PAYMENT') throw badUserInput('Only a payment can apply to a charge.')
      if (!charge || !isSameTransactee(charge, input)) {
        throw badUserInput('appliesToId must be a saved charge of the same unit or project.')
      }
    }

    const { vendorId = charge?.vendorId ?? null } = input
    const { fundingDirectiveId = charge?.fundingDirectiveId ?? null } = input
    if (vendorId && transacteeType === 'UNIT') {
      throw badUserInput("Only a project's transaction can have a vendor.")
    }
    if (
      fundingDirectiveId &&
      transacteeType === 'PROJECT' &&
      !funding.some(
        (link) => link.projectId === transacteeId && link.fundingDirectiveId === fundingDirectiveId,
      )
    ) {
      throw badUserInput("fundingDirectiveId must be one of the project's funding directives.")
    }

    return {
      id: input.id ?? undefined,
      data: {
        sortOrder,
        transacteeType,
        transacteeId,
        kind,
        category: input.category ?? null,
        amountCents,
        vendorId,
        fundingDirectiveId,
        dueDate: input.dueDate ?? null,
        description: description || null,
        notes: input.notes ?? null,
        personId: input.personId ?? null,
        paidBy: input.paidBy ?? null,
        method: input.method ?? null,
        appliesToId: appliesToId ?? null,
      },
    }
  })
  return { rows, removedIds }
}
