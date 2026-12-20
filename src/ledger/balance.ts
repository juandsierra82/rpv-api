import type { Prisma } from '../generated/prisma/client.ts'

/** The ledger fields the balance needs. Add fields here as the calculation grows. */
export const balanceFields = {
  kind: true,
  amountCents: true,
} satisfies Prisma.UnitTransactionSelect

export type BalanceEntry = Prisma.UnitTransactionGetPayload<{ select: typeof balanceFields }>

export type BalanceStatus = 'OWES' | 'CREDIT' | 'PAID_UP'

/** How an entry counts toward the balance: charges add, payments subtract. */
export function signedAmountCents(entry: BalanceEntry): number {
  return entry.kind === 'CHARGE' ? entry.amountCents : -entry.amountCents
}

/** Charges minus payments, in cents. Positive means the unit owes money. */
export function calculateBalanceCents(entries: BalanceEntry[]): number {
  return entries.reduce((balance, entry) => balance + signedAmountCents(entry), 0)
}

export function balanceStatus(balanceCents: number): BalanceStatus {
  if (balanceCents > 0) return 'OWES'
  if (balanceCents < 0) return 'CREDIT'
  return 'PAID_UP'
}
