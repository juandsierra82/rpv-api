import { describe, expect, it } from 'vitest'
import { balanceStatus, calculateBalanceCents, signedAmountCents } from './balance.ts'

describe('calculateBalanceCents', () => {
  it('is 0 with no entries', () => {
    expect(calculateBalanceCents([])).toBe(0)
  })

  it('adds charges and subtracts payments', () => {
    expect(
      calculateBalanceCents([
        { kind: 'CHARGE', amountCents: 25000 },
        { kind: 'CHARGE', amountCents: 5000 },
        { kind: 'PAYMENT', amountCents: 10000 },
      ]),
    ).toBe(20000)
  })

  it('goes negative when payments exceed charges (a credit)', () => {
    expect(calculateBalanceCents([{ kind: 'PAYMENT', amountCents: 10000 }])).toBe(-10000)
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
