import { describe, expect, it } from 'vitest'
import type { RepeatUnit } from '../generated/prisma/client.ts'
import type { ScheduleDay, ScheduleFrequency } from '../graphql/generated/resolvers-types.ts'
import { isDueDate, nextDueDate, toRepeat, toSchedule, type Schedule } from './schedule.ts'

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const text = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null

const repeats = (
  start: string,
  every: number,
  unit: RepeatUnit,
  ends: Partial<Schedule> = {},
): Schedule => ({
  repeatStartDate: day(start),
  repeatEvery: every,
  repeatUnit: unit,
  repeatWeek: null,
  projectedEndDate: null,
  actualEndDate: null,
  ...ends,
})

/** The first due dates, marking each one done. */
function firstDates(schedule: Schedule, count: number) {
  const done: Date[] = []
  while (done.length < count) {
    const next = nextDueDate(schedule, done)
    if (!next) break
    done.push(next)
  }
  return done.map(text)
}

describe('nextDueDate', () => {
  it.each([
    ['2027-01-30', 3, 'DAY', ['2027-01-30', '2027-02-02', '2027-02-05']],
    ['2026-12-21', 2, 'WEEK', ['2026-12-21', '2027-01-04', '2027-01-18']],
    ['2027-01-31', 1, 'MONTH', ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']],
    ['2026-11-30', 3, 'MONTH', ['2026-11-30', '2027-02-28', '2027-05-30']],
    [
      '2024-02-29',
      1,
      'YEAR',
      ['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29'],
    ],
  ] as const)('from %s every %i %s', (start, every, unit, expected) => {
    expect(firstDates(repeats(start, every, unit), expected.length)).toEqual(expected)
  })

  it('is the oldest one missed, even when later ones are done', () => {
    const schedule = repeats('2027-01-01', 1, 'MONTH')
    expect(text(nextDueDate(schedule, [day('2027-01-01'), day('2027-03-01')]))).toBe('2027-02-01')
  })

  it('ignores done dates from an earlier schedule', () => {
    expect(text(nextDueDate(repeats('2027-02-15', 1, 'MONTH'), [day('2027-01-01')]))).toBe(
      '2027-02-15',
    )
  })

  it('includes the projected end date, and nothing after it', () => {
    const schedule = repeats('2027-01-01', 1, 'MONTH', { projectedEndDate: day('2027-02-01') })
    expect(firstDates(schedule, 5)).toEqual(['2027-01-01', '2027-02-01'])
  })

  it('is null once ended, or without a schedule', () => {
    const ended = repeats('2027-01-01', 1, 'DAY', { actualEndDate: day('2027-06-01') })
    expect(nextDueDate(ended, [])).toBeNull()
    expect(nextDueDate({ ...ended, ...toRepeat(null), actualEndDate: null }, [])).toBeNull()
  })
})

describe('isDueDate', () => {
  it.each([
    ['2027-01-31', 1, 'MONTH', '2027-02-28', true],
    ['2027-01-31', 1, 'MONTH', '2027-03-28', false],
    ['2027-01-31', 2, 'MONTH', '2027-02-28', false],
    ['2027-01-31', 1, 'MONTH', '2026-12-31', false],
    ['2027-01-01', 2, 'WEEK', '2027-01-15', true],
    ['2027-01-01', 2, 'WEEK', '2027-01-08', false],
    ['2027-01-01', 3, 'DAY', '2027-01-07', true],
    ['2024-02-29', 1, 'YEAR', '2025-02-28', true],
    ['2024-02-29', 1, 'YEAR', '2025-08-29', false],
  ] as const)('from %s every %i %s, %s is %s', (start, every, unit, date, expected) => {
    expect(isDueDate(repeats(start, every, unit), day(date))).toBe(expected)
  })

  it.each(['projectedEndDate', 'actualEndDate'] as const)('stops after the %s', (field) => {
    const schedule = repeats('2027-01-01', 1, 'DAY', { [field]: day('2027-01-05') })
    expect(isDueDate(schedule, day('2027-01-05'))).toBe(true)
    expect(isDueDate(schedule, day('2027-01-06'))).toBe(false)
  })
})

describe('schedules by weekday', () => {
  const open = { projectedEndDate: null, actualEndDate: null }
  const scheduled = (startDate: string, frequency: ScheduleFrequency, on: ScheduleDay) => ({
    ...open,
    ...toRepeat({ startDate: day(startDate), frequency, on }),
  })

  it.each([
    [
      '2027-01-07',
      'MONTHLY',
      'SAME_WEEKDAY',
      ['2027-01-07', '2027-02-04', '2027-03-04', '2027-04-01'],
    ],
    [
      '2027-01-28',
      'MONTHLY',
      'SAME_WEEKDAY',
      ['2027-01-28', '2027-02-25', '2027-03-25', '2027-04-22'],
    ],
    [
      '2027-01-28',
      'MONTHLY',
      'LAST_WEEKDAY',
      ['2027-01-28', '2027-02-25', '2027-03-25', '2027-04-29'],
    ],
    [
      '2027-01-29',
      'MONTHLY',
      'SAME_WEEKDAY',
      ['2027-01-29', '2027-02-26', '2027-03-26', '2027-04-30'],
    ],
    ['2026-11-10', 'QUARTERLY', 'SAME_WEEKDAY', ['2026-11-10', '2027-02-09', '2027-05-11']],
    ['2027-03-09', 'YEARLY', 'SAME_WEEKDAY', ['2027-03-09', '2028-03-14', '2029-03-13']],
  ] as const)('from %s %s on %s', (start, frequency, on, expected) => {
    const schedule = scheduled(start, frequency, on)
    expect(firstDates(schedule, expected.length)).toEqual(expected)
    for (const date of expected) expect(isDueDate(schedule, day(date))).toBe(true)
  })

  it('the same date a month later is not due', () => {
    const schedule = scheduled('2027-01-07', 'MONTHLY', 'SAME_WEEKDAY')
    expect(isDueDate(schedule, day('2027-02-07'))).toBe(false)
  })

  it.each([
    ['2027-01-07', 'MONTHLY', 'LAST_WEEKDAY', /last one of its weekday/],
    ['2027-01-07', 'WEEKLY', 'SAME_WEEKDAY', /monthly or less often/],
  ] as const)('rejects %s %s on %s', (start, frequency, on, message) => {
    expect(() => scheduled(start, frequency, on)).toThrow(message)
  })
})

describe('toSchedule', () => {
  it.each([
    ['2027-01-07', 'DAILY', 'SAME_DATE', 'Every day'],
    ['2027-01-07', 'WEEKLY', 'SAME_DATE', 'Every Thursday'],
    ['2027-01-07', 'EVERY_TWO_WEEKS', 'SAME_DATE', 'Every other Thursday'],
    ['2027-01-07', 'MONTHLY', 'SAME_DATE', 'The 7th of every month'],
    ['2027-01-11', 'MONTHLY', 'SAME_DATE', 'The 11th of every month'],
    ['2027-01-22', 'MONTHLY', 'SAME_DATE', 'The 22nd of every month'],
    ['2027-01-31', 'MONTHLY', 'SAME_DATE', 'Last day of every month'],
    ['2027-01-07', 'MONTHLY', 'SAME_WEEKDAY', 'First Thursday of every month'],
    ['2027-01-29', 'QUARTERLY', 'LAST_WEEKDAY', 'Last Friday of the month, every 3 months'],
    ['2027-01-03', 'TWICE_A_YEAR', 'SAME_DATE', 'The 3rd of the month, every 6 months'],
    ['2027-03-09', 'YEARLY', 'SAME_DATE', 'Every March 9'],
    ['2027-03-09', 'YEARLY', 'SAME_WEEKDAY', 'Second Tuesday of every March'],
  ] as const)('gives back %s %s on %s, labeled "%s"', (start, frequency, on, label) => {
    const input = { startDate: day(start), frequency, on }
    expect(toSchedule(toRepeat(input))).toEqual({ ...input, label })
  })

  it('is null without a schedule, and fails on a repeat no frequency has', () => {
    expect(toSchedule(toRepeat(null))).toBeNull()
    expect(() => toSchedule(repeats('2027-01-01', 5, 'WEEK'))).toThrow('every 5 WEEK')
  })
})
