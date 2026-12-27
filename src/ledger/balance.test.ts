import { describe, expect, it } from 'vitest'
import { balanceCents, balanceStatus, signedAmountCents } from './balance.ts'

describe('balanceCents', () => {
  it.each([
    [0, 0, 0],
    [30000, 10000, 20000],
    [0, 10000, -10000],
  ])('%i charged and %i paid is %i', (chargedCents, paidCents, expected) => {
    expect(balanceCents({ chargedCents, paidCents })).toBe(expected)
  })
})

describe('signedAmountCents', () => {
  it('is positive for a charge and negative for a payment', () => {
    expect(signedAmountCents({ kind: 'CHARGE', amountCents: 2500 })).toBe(2500)
    expect(signedAmountCents({ kind: 'PAYMENT', amountCents: 2500 })).toBe(-2500)
  })
})

describe('balanceStatus', () => {
  it.each([
    [1, 'OWES'],
    [25000, 'OWES'],
    [0, 'PAID_UP'],
    [-1, 'CREDIT'],
  ] as const)('%i cents is %s', (cents, status) => {
    expect(balanceStatus(cents)).toBe(status)
  })
})
