import { toRepeat, type Repeat } from '../projects/schedule.ts'
import { badUserInput } from './errors.ts'
import type { ScheduleInput } from './generated/resolvers-types.ts'

/** Trims a required text and rejects an empty one. */
export function requiredText(value: string, field: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw badUserInput(`${field} cannot be empty.`)
  return trimmed
}

export function checkDates(
  start: Date | null | undefined,
  end: Date | null | undefined,
  endField: string,
  startField = 'startDate',
) {
  if (start && end && end < start) {
    throw badUserInput(`${endField} cannot be before ${startField}.`)
  }
}

interface ProjectDates {
  projectedStartDate: Date | null
  projectedEndDate: Date | null
  actualStartDate: Date | null
  actualEndDate: Date | null
}

/** The dates after an input is applied (omitted ones keep their current value), checked. */
function checkProjectDates(
  input: { [Field in keyof ProjectDates]?: Date | null },
  current?: ProjectDates,
): ProjectDates {
  const {
    projectedStartDate = current?.projectedStartDate ?? null,
    projectedEndDate = current?.projectedEndDate ?? null,
    actualStartDate = current?.actualStartDate ?? null,
    actualEndDate = current?.actualEndDate ?? null,
  } = input
  checkDates(projectedStartDate, projectedEndDate, 'projectedEndDate', 'projectedStartDate')
  checkDates(actualStartDate, actualEndDate, 'actualEndDate', 'actualStartDate')
  return { projectedStartDate, projectedEndDate, actualStartDate, actualEndDate }
}

/** The dates and repeats after an input is applied (omitted ones keep their current value), checked. */
export const checkSchedule = (
  input: Parameters<typeof checkProjectDates>[0] & { schedule?: ScheduleInput | null },
  current?: ProjectDates & Repeat,
): ProjectDates & Repeat => {
  const { repeatStartDate, repeatEvery, repeatUnit, repeatWeek } =
    input.schedule === undefined && current ? current : toRepeat(input.schedule ?? null)
  return {
    ...checkProjectDates(input, current),
    repeatStartDate,
    repeatEvery,
    repeatUnit,
    repeatWeek,
  }
}
