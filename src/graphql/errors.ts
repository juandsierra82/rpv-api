import { unwrapResolverError } from '@apollo/server/errors'
import { GraphQLError, type GraphQLFormattedError } from 'graphql'
import { Prisma } from '../generated/prisma/client.ts'

export function badUserInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } })
}

export function forbidden(message = 'You do not have permission to do this.'): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'FORBIDDEN', http: { status: 403 } } })
}

/** A limit was reached (ours or an outside service's); clients show the message. */
export function rateLimited(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'RATE_LIMITED' } })
}

/** The same answer Prisma gives for a missing record (P2025), for records the API hides. */
export function notFound(): GraphQLError {
  return new GraphQLError('Record not found.', { extensions: { code: 'NOT_FOUND' } })
}

export function conflict(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'CONFLICT' } })
}

/**
 * For update inputs: `undefined` leaves the field unchanged.
 * `null` is rejected for fields that cannot be empty.
 */
export function notNull<T>(value: T | null | undefined, field: string): T | undefined {
  if (value === null) throw badUserInput(`${field} cannot be null.`)
  return value
}

// Prisma error codes: https://www.prisma.io/docs/orm/reference/error-reference
const prismaErrors: Record<string, { code: string; message: (meta: unknown) => string }> = {
  P2002: { code: 'CONFLICT', message: () => 'A record with this unique value already exists.' },
  P2003: {
    code: 'BAD_USER_INPUT',
    message: () => 'A referenced record (for example the unit or person) does not exist.',
  },
  // P2007: the database rejected a value, e.g. an id that isn't a UUID. P2023 is the older code for the same case.
  P2007: { code: 'BAD_USER_INPUT', message: () => 'An id or value is not in a valid format.' },
  P2023: { code: 'BAD_USER_INPUT', message: () => 'An id or value is not in a valid format.' },
  P2025: { code: 'NOT_FOUND', message: () => 'Record not found.' },
}

export function knownPrismaError(error: unknown): { code: string; message: string } | undefined {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return undefined
  const known = prismaErrors[error.code]
  return known && { code: known.code, message: known.message(error.meta) }
}

/** Turn known database errors into clear GraphQL errors; hide details of unexpected ones in production. */
export function createFormatError(hideInternalErrors: boolean) {
  return (formatted: GraphQLFormattedError, error: unknown): GraphQLFormattedError => {
    const original = unwrapResolverError(error)
    const known = knownPrismaError(original)
    if (known) {
      return { ...formatted, message: known.message, extensions: { code: known.code } }
    }

    const code = formatted.extensions?.code
    if (hideInternalErrors && (code === undefined || code === 'INTERNAL_SERVER_ERROR')) {
      return { message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }
    }
    return formatted
  }
}
