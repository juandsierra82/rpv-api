import type { Transaction } from '../generated/prisma/client.ts'

export type BalanceStatus = 'OWES' | 'CREDIT' | 'PAID_UP'

/** How a transaction counts toward the balance: charges add, payments subtract. */
export function signedAmountCents(entry: Pick<Transaction, 'kind' | 'amountCents'>): number {
  return entry.kind === 'CHARGE' ? entry.amountCents : -entry.amountCents
}

/** The stored totals of a unit, project or vendor as a balance. Positive means money is owed. */
export function balanceCents(totals: { chargedCents: number; paidCents: number }): number {
  return totals.chargedCents - totals.paidCents
}

export function balanceStatus(cents: number): BalanceStatus {
  if (cents > 0) return 'OWES'
  if (cents < 0) return 'CREDIT'
  return 'PAID_UP'
}
