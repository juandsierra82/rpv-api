import { Kind } from 'graphql'
import { describe, expect, it } from 'vitest'
import { DateScalar, DateTimeScalar } from './scalars.ts'

describe('Date scalar', () => {
  it('parses YYYY-MM-DD to UTC midnight', () => {
    expect(DateScalar.coerceInputValue('2027-01-14')).toEqual(new Date('2027-01-14T00:00:00.000Z'))
  })

  it.each(['2027-02-30', '2027-13-01', '14/01/2027', '2027-1-4', ''])('rejects "%s"', (value) => {
    expect(() => DateScalar.coerceInputValue(value)).toThrow(
      expect.objectContaining({ extensions: { code: 'BAD_USER_INPUT' } }),
    )
  })

  it('rejects non-strings', () => {
    expect(() => DateScalar.coerceInputValue(20270114)).toThrow(/YYYY-MM-DD/)
  })

  it('parses string literals and rejects other literal kinds', () => {
    expect(DateScalar.coerceInputLiteral?.({ kind: Kind.STRING, value: '2027-01-14' })).toEqual(
      new Date('2027-01-14T00:00:00.000Z'),
    )
    expect(() => DateScalar.coerceInputLiteral?.({ kind: Kind.INT, value: '1' })).toThrow(
      /YYYY-MM-DD/,
    )
  })

  it('outputs only the date part', () => {
    expect(DateScalar.coerceOutputValue(new Date('2027-01-14T00:00:00.000Z'))).toBe('2027-01-14')
    expect(DateScalar.coerceOutputValue('2027-01-14')).toBe('2027-01-14')
  })
})

describe('DateTime scalar', () => {
  it('parses string literals and rejects other literal kinds', () => {
    const value = '2026-12-19T15:04:05.000Z'
    expect(DateTimeScalar.coerceInputLiteral?.({ kind: Kind.STRING, value })).toEqual(
      new Date(value),
    )
    expect(() => DateTimeScalar.coerceInputLiteral?.({ kind: Kind.INT, value: '1' })).toThrow(
      /ISO 8601/,
    )
  })

  it('parses ISO strings and outputs ISO strings', () => {
    const value = '2026-12-19T15:04:05.000Z'
    expect(DateTimeScalar.coerceInputValue(value)).toEqual(new Date(value))
    expect(DateTimeScalar.coerceOutputValue(new Date(value))).toBe(value)
  })

  it('rejects invalid values', () => {
    expect(() => DateTimeScalar.coerceInputValue('not a date')).toThrow(/ISO 8601/)
    expect(() => DateTimeScalar.coerceInputValue(123)).toThrow(/ISO 8601/)
  })
})
