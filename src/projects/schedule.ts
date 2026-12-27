import type { RepeatUnit } from '../generated/prisma/client.ts'
import { badUserInput } from '../graphql/errors.ts'
import type {
  Schedule as ScheduleView,
  ScheduleDay,
  ScheduleFrequency,
  ScheduleInput,
} from '../graphql/generated/resolvers-types.ts'

/** When a project, workflow or step repeats: from its first due date, every so many units. */
export interface Repeat {
  repeatStartDate: Date | null
  repeatEvery: number | null
  repeatUnit: RepeatUnit | null
  /** On the start date's weekday: 1 to 4 for the first to fourth of the month, -1 for the last. */
  repeatWeek: number | null
}

export interface Schedule extends Repeat {
  projectedEndDate: Date | null
  actualEndDate: Date | null
}

const DAY_MS = 24 * 60 * 60 * 1000

const FREQUENCIES: Record<ScheduleFrequency, { every: number; unit: RepeatUnit }> = {
  DAILY: { every: 1, unit: 'DAY' },
  WEEKLY: { every: 1, unit: 'WEEK' },
  EVERY_TWO_WEEKS: { every: 2, unit: 'WEEK' },
  MONTHLY: { every: 1, unit: 'MONTH' },
  QUARTERLY: { every: 3, unit: 'MONTH' },
  TWICE_A_YEAR: { every: 6, unit: 'MONTH' },
  YEARLY: { every: 1, unit: 'YEAR' },
}

const LAST = -1

/** The number of the date's weekday in its month: 1 for the first Thursday, up to 5. */
const weekOfMonth = (date: Date) => Math.ceil(date.getUTCDate() / 7)

const lastDayOfMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month + 1, 0)).getUTCDate()

const isLastWeekday = (date: Date) =>
  date.getUTCDate() + 7 > lastDayOfMonth(date.getUTCFullYear(), date.getUTCMonth())

function repeatWeekOf(startDate: Date, on: ScheduleDay): number | null {
  if (on === 'SAME_DATE') return null
  if (on === 'LAST_WEEKDAY') {
    if (!isLastWeekday(startDate)) {
      throw badUserInput(
        'For LAST_WEEKDAY, startDate must be the last one of its weekday that month.',
      )
    }
    return LAST
  }
  const week = weekOfMonth(startDate)
  return week > 4 ? LAST : week
}

/** The columns for a schedule as the API takes it; null stops the repeats. */
export function toRepeat(input: ScheduleInput | null): Repeat {
  if (!input) {
    return { repeatStartDate: null, repeatEvery: null, repeatUnit: null, repeatWeek: null }
  }
  const { startDate, frequency } = input
  const on = input.on ?? 'SAME_DATE'
  const { every, unit } = FREQUENCIES[frequency]
  if ((unit === 'DAY' || unit === 'WEEK') && on !== 'SAME_DATE') {
    throw badUserInput(`${on} is only for schedules that repeat monthly or less often.`)
  }
  return {
    repeatStartDate: startDate,
    repeatEvery: every,
    repeatUnit: unit,
    repeatWeek: repeatWeekOf(startDate, on),
  }
}

const format = (date: Date, options: Intl.DateTimeFormatOptions) =>
  date.toLocaleDateString('en-US', { ...options, timeZone: 'UTC' })

function ordinal(day: number): string {
  const ending = day > 10 && day < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][day % 10] ?? 'th')
  return `${String(day)}${ending}`
}

function labelOf(start: Date, frequency: ScheduleFrequency, week: number | null): string {
  const weekday = format(start, { weekday: 'long' })
  const month = format(start, { month: 'long' })
  const date = start.getUTCDate()
  const place = week === null ? null : (['First', 'Second', 'Third', 'Fourth'][week - 1] ?? 'Last')
  const day = place ? `${place} ${weekday}` : date === 31 ? 'Last day' : `The ${ordinal(date)}`
  return {
    DAILY: 'Every day',
    WEEKLY: `Every ${weekday}`,
    EVERY_TWO_WEEKS: `Every other ${weekday}`,
    MONTHLY: `${day} of every month`,
    QUARTERLY: `${day} of the month, every 3 months`,
    TWICE_A_YEAR: `${day} of the month, every 6 months`,
    YEARLY: place ? `${day} of every ${month}` : `Every ${month} ${String(date)}`,
  }[frequency]
}

/** The schedule as the API sends it; null when it doesn't repeat. */
export function toSchedule(repeat: Repeat): ScheduleView | null {
  const { repeatStartDate: startDate, repeatEvery, repeatUnit, repeatWeek } = repeat
  if (!startDate) return null
  const frequency = (Object.keys(FREQUENCIES) as ScheduleFrequency[]).find(
    (name) => FREQUENCIES[name].every === repeatEvery && FREQUENCIES[name].unit === repeatUnit,
  )
  if (!frequency) {
    throw new Error(`No frequency repeats every ${String(repeatEvery)} ${String(repeatUnit)}.`)
  }
  const on =
    repeatWeek === null ? 'SAME_DATE' : repeatWeek === LAST ? 'LAST_WEEKDAY' : 'SAME_WEEKDAY'
  return { startDate, frequency, on, label: labelOf(startDate, frequency, repeatWeek) }
}

/** The day of the month of its first to fourth, or last, such weekday. */
function weekdayInMonth(year: number, month: number, weekday: number, week: number): number {
  const weekdayOf = (day: number) => new Date(Date.UTC(year, month, day)).getUTCDay()
  if (week === LAST) {
    const lastDay = lastDayOfMonth(year, month)
    return lastDay - ((weekdayOf(lastDay) - weekday + 7) % 7)
  }
  return 1 + ((weekday - weekdayOf(1) + 7) % 7) + (week - 1) * 7
}

/**
 * The due date number `index`, from 0. Always counted from the first one: adding months one at a time
 * would turn Jan 31 → Feb 28 into the 28th for good.
 */
function dueDate(
  start: Date,
  every: number,
  unit: RepeatUnit,
  week: number | null,
  index: number,
): Date {
  const amount = every * index
  if (unit === 'DAY' || unit === 'WEEK') {
    return new Date(start.getTime() + amount * (unit === 'WEEK' ? 7 : 1) * DAY_MS)
  }
  const year = start.getUTCFullYear()
  const month = start.getUTCMonth() + amount * (unit === 'YEAR' ? 12 : 1)
  const day =
    week === null
      ? Math.min(start.getUTCDate(), lastDayOfMonth(year, month))
      : weekdayInMonth(year, month, start.getUTCDay(), week)
  return new Date(Date.UTC(year, month, day))
}

const isPast = (date: Date, end: Date | null) => end !== null && date > end

/** The oldest due date not done yet; null when it doesn't repeat, has ended, or has none left. */
export function nextDueDate(schedule: Schedule, doneDates: Date[]): Date | null {
  const { repeatStartDate, repeatEvery, repeatUnit, repeatWeek } = schedule
  const { projectedEndDate, actualEndDate } = schedule
  if (!repeatStartDate || !repeatEvery || !repeatUnit || actualEndDate) return null
  const done = new Set(doneDates.map((date) => date.getTime()))
  let index = 0
  let due = repeatStartDate
  while (done.has(due.getTime()))
    due = dueDate(repeatStartDate, repeatEvery, repeatUnit, repeatWeek, ++index)
  return isPast(due, projectedEndDate) ? null : due
}

/** Whether the schedule has this due date. */
export function isDueDate(schedule: Schedule, date: Date): boolean {
  const { repeatStartDate, repeatEvery, repeatUnit, repeatWeek } = schedule
  const { projectedEndDate, actualEndDate } = schedule
  if (!repeatStartDate || !repeatEvery || !repeatUnit || date < repeatStartDate) return false
  if (isPast(date, projectedEndDate) || isPast(date, actualEndDate)) return false
  const days = (date.getTime() - repeatStartDate.getTime()) / DAY_MS
  const months =
    (date.getUTCFullYear() - repeatStartDate.getUTCFullYear()) * 12 +
    date.getUTCMonth() -
    repeatStartDate.getUTCMonth()
  const units = { DAY: days, WEEK: days / 7, MONTH: months, YEAR: months / 12 }[repeatUnit]
  const index = units / repeatEvery
  return (
    Number.isInteger(index) &&
    dueDate(repeatStartDate, repeatEvery, repeatUnit, repeatWeek, index).getTime() ===
      date.getTime()
  )
}
