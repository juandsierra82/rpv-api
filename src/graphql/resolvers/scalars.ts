import { GraphQLError, GraphQLScalarType, Kind } from 'graphql'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function invalid(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } })
}

/** "2027-01-14" → Date at UTC midnight (how Prisma stores @db.Date). Rejects impossible dates like 2027-02-30. */
function parseDate(value: unknown): Date {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) {
    throw invalid('Date must be a string in YYYY-MM-DD format.')
  }
  const date = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw invalid(`"${value}" is not a valid date.`)
  }
  return date
}

function parseDateTime(value: unknown): Date {
  const date = typeof value === 'string' ? new Date(value) : new Date(Number.NaN)
  if (Number.isNaN(date.getTime())) {
    throw invalid('DateTime must be an ISO 8601 string, e.g. 2026-12-19T15:04:05.000Z.')
  }
  return date
}

export const DateScalar = new GraphQLScalarType<Date, string>({
  name: 'Date',
  description: 'Calendar date in ISO format, e.g. "2027-01-14".',
  coerceOutputValue(value) {
    const date = value instanceof Date ? value : parseDate(value)
    return date.toISOString().slice(0, 10)
  },
  coerceInputValue: parseDate,
  coerceInputLiteral(node) {
    if (node.kind !== Kind.STRING) throw invalid('Date must be a string in YYYY-MM-DD format.')
    return parseDate(node.value)
  },
})

export const DateTimeScalar = new GraphQLScalarType<Date, string>({
  name: 'DateTime',
  description: 'Timestamp in ISO 8601 format.',
  coerceOutputValue(value) {
    const date = value instanceof Date ? value : parseDateTime(value)
    return date.toISOString()
  },
  coerceInputValue: parseDateTime,
  coerceInputLiteral(node) {
    if (node.kind !== Kind.STRING) throw invalid('DateTime must be an ISO 8601 string.')
    return parseDateTime(node.value)
  },
})
