import type { Prisma, Transaction } from '../generated/prisma/client.ts'
import { badUserInput, conflict, notFound } from '../graphql/errors.ts'
import type { PaymentMatchInput } from '../graphql/generated/resolvers-types.ts'
import { isSameTransactee, lockLedger } from './ledgerRules.ts'

type Tx = Prisma.TransactionClient

const sum = (items: { amountCents: number }[]) =>
  items.reduce((total, { amountCents }) => total + amountCents, 0)

const withReversal = { group: { select: { reversedBy: { select: { id: true } } } } } as const

/** A new payment and the charge it was entered for. */
export interface PaymentFor {
  id: string
  amountCents: number
  chargeId: string
}

/** Matches new payments to their charges, up to what each still owes. The rest stays credit. */
export async function matchToCharges(tx: Tx, payments: PaymentFor[]): Promise<void> {
  if (payments.length === 0) return
  const charges = await tx.transaction.findMany({
    where: { id: { in: payments.map(({ chargeId }) => chargeId) } },
    include: { coveringPayments: true },
  })
  const owed = new Map(
    charges.map((charge) => [charge.id, charge.amountCents - sum(charge.coveringPayments)]),
  )
  const matches = payments.flatMap(({ id, amountCents, chargeId }) => {
    const left = owed.get(chargeId) ?? 0
    const covered = Math.min(amountCents, left)
    owed.set(chargeId, left - covered)
    return covered > 0 ? [{ paymentId: id, chargeId, amountCents: covered }] : []
  })
  await tx.paymentMatch.createMany({ data: matches })
}

/** Replaces what a payment covers. No amounts change, so its group may be sent already. */
export async function replaceMatches(tx: Tx, paymentId: string, inputs: PaymentMatchInput[]) {
  await lockLedger(tx)
  const payment = await tx.transaction.findUnique({
    where: { id: paymentId },
    include: withReversal,
  })
  if (!payment) throw notFound()
  if (payment.kind !== 'PAYMENT' || payment.amountCents < 0) {
    throw badUserInput('paymentId must be a payment.')
  }
  if (payment.group.reversedBy) throw conflict('This payment was reversed.')
  if (inputs.some(({ amountCents }) => amountCents <= 0)) {
    throw badUserInput('amountCents must be greater than 0.')
  }
  const chargeIds = inputs.map(({ chargeId }) => chargeId)
  if (new Set(chargeIds).size < chargeIds.length) {
    throw badUserInput('List each charge once.')
  }
  if (sum(inputs) > payment.amountCents) {
    throw badUserInput('The matches add up to more than the payment.')
  }

  const charges = await tx.transaction.findMany({
    where: { id: { in: chargeIds } },
    include: { ...withReversal, coveringPayments: { where: { paymentId: { not: paymentId } } } },
  })
  for (const { chargeId, amountCents } of inputs) {
    const charge = charges.find(({ id }) => id === chargeId)
    if (!charge || !isCharge(charge) || !isSameTransactee(charge, payment)) {
      throw badUserInput('chargeId must be a charge of the same unit or project.')
    }
    if (charge.group.reversedBy) throw conflict('This charge was reversed.')
    if (amountCents > charge.amountCents - sum(charge.coveringPayments)) {
      throw badUserInput(`That is more than is still owed on "${charge.description ?? ''}".`)
    }
  }
  await tx.paymentMatch.deleteMany({ where: { paymentId } })
  await tx.paymentMatch.createMany({ data: inputs.map((input) => ({ ...input, paymentId })) })
}

const isCharge = ({ kind, amountCents }: Transaction) => kind === 'CHARGE' && amountCents > 0
