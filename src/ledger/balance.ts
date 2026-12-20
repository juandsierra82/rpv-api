import type { Prisma } from '../generated/prisma/client.ts'

/** The ledger fields the balance needs. Add fields here as the calculation grows. */
export const balanceFields = {
  kind: true,
  amountCents: true,
} satisfies Prisma.UnitTransactionSelect

export type BalanceEntry = Prisma.UnitTransactionGetPayload<{ select: typeof balanceFields }>

/** Charges minus payments, in cents. Positive means the unit owes money. */
export function calculateBalanceCents(entries: BalanceEntry[]): number {
  return entries.reduce(
    (balance, entry) =>
      entry.kind === 'CHARGE' ? balance + entry.amountCents : balance - entry.amountCents,
    0,
  )
}
