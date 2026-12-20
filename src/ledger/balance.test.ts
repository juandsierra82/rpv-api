import { describe, expect, it } from 'vitest'
import { calculateBalanceCents } from './balance.ts'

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
