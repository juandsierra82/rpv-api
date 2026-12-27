import { randomUUID } from 'node:crypto'
import type { Prisma, Transaction } from '../generated/prisma/client.ts'
import { badUserInput, conflict } from '../graphql/errors.ts'
import type { TransactionInput } from '../graphql/generated/resolvers-types.ts'

type Tx = Prisma.TransactionClient

/**
 * One ledger change at a time, until the transaction ends. Without it, two admins could each pass a
 * check the other's change breaks. The database triggers check the same rules again.
 */
export const lockLedger = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(7180001)`

export const isSameTransactee = (
  a: Pick<Transaction, 'transacteeType' | 'transacteeId'>,
  b: Pick<Transaction, 'transacteeType' | 'transacteeId'>,
) => a.transacteeType === b.transacteeType && a.transacteeId === b.transacteeId

/** CONFLICT when a payment outside `ids` covers one of them, e.g. another check's. */
export async function assertNoPayments(tx: Tx, ids: string[], message: string) {
  const payments = await tx.paymentMatch.count({
    where: { chargeId: { in: ids }, paymentId: { notIn: ids } },
  })
  if (payments > 0) throw conflict(message)
}

/**
 * Checks a group's transactions and turns them into rows, in order. `current` are the ones the group
 * has now. The same few queries however many transactions there are. `rematched` are the kept ones
 * whose matches the input replaces, and `payments` the ones to match to a charge once saved.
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
  const rematchedIds = inputs.flatMap(({ id, appliesToId }) =>
    id && appliesToId !== undefined ? [id] : [],
  )
  const matches = await tx.paymentMatch.findMany({
    where: {
      paymentId: { notIn: rematchedIds },
      OR: [{ paymentId: { in: keptIds } }, { chargeId: { in: keptIds } }],
    },
  })
  const changedIds: string[] = []
  for (const input of inputs) {
    const before = input.id ? currentById.get(input.id) : undefined
    if (!before) continue
    const matched = matches
      .filter(({ paymentId, chargeId }) => paymentId === before.id || chargeId === before.id)
      .reduce((total, { amountCents }) => total + amountCents, 0)
    if (before.kind !== input.kind || !isSameTransactee(before, input)) {
      if (matched > 0) {
        throw conflict('A matched charge or payment cannot change its kind, unit or project.')
      }
      changedIds.push(before.id)
    }
    if (input.amountCents > 0 && input.amountCents < matched) {
      throw conflict('The amount cannot be less than what is already matched.')
    }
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
      where: {
        id: { in: chargeIds },
        kind: 'CHARGE',
        amountCents: { gt: 0 },
        group: { reversedBy: null },
      },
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
        throw badUserInput(
          'appliesToId must be a saved charge of the same unit or project, not a reversed one.',
        )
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
      isNew: !input.id,
      data: {
        id: input.id ?? randomUUID(),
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
      },
    }
  })
  const payments = rows.flatMap(({ data: { id, amountCents } }, index) => {
    const chargeId = inputs[index]?.appliesToId
    return chargeId ? [{ id, amountCents, chargeId }] : []
  })
  return { rows, removedIds, rematchedIds, payments }
}
