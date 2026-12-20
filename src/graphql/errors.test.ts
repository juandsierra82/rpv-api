import { GraphQLError } from 'graphql'
import { describe, expect, it } from 'vitest'
import { Prisma } from '../generated/prisma/client.ts'
import { badUserInput, conflict, createFormatError, knownPrismaError, notNull } from './errors.ts'

function prismaError(code: string) {
  return new Prisma.PrismaClientKnownRequestError('database error', {
    code,
    clientVersion: Prisma.prismaVersion.client,
  })
}

describe('error helpers', () => {
  it('badUserInput and conflict set their codes', () => {
    expect(badUserInput('bad').extensions.code).toBe('BAD_USER_INPUT')
    expect(conflict('taken').extensions.code).toBe('CONFLICT')
  })

  it('notNull keeps undefined and values, and rejects null', () => {
    expect(notNull<string>(undefined, 'name')).toBeUndefined()
    expect(notNull('Jane', 'name')).toBe('Jane')
    expect(() => notNull(null, 'name')).toThrow('name cannot be null.')
  })
})

describe('knownPrismaError', () => {
  it.each([
    ['P2002', 'CONFLICT'],
    ['P2003', 'BAD_USER_INPUT'],
    ['P2007', 'BAD_USER_INPUT'],
    ['P2023', 'BAD_USER_INPUT'],
    ['P2025', 'NOT_FOUND'],
  ])('maps %s to %s', (prismaCode, code) => {
    expect(knownPrismaError(prismaError(prismaCode))?.code).toBe(code)
  })

  it('ignores unmapped codes and other errors', () => {
    expect(knownPrismaError(prismaError('P2000'))).toBeUndefined()
    expect(knownPrismaError(new Error('boom'))).toBeUndefined()
  })
})

describe('createFormatError', () => {
  const formatted = { message: 'database error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }

  it('turns a known Prisma error into its GraphQL code', () => {
    const error = new GraphQLError('wrapped', {
      cause: prismaError('P2025'),
      path: ['deleteUnit'],
    })
    expect(createFormatError(false)(formatted, error)).toMatchObject({
      message: 'Record not found.',
      extensions: { code: 'NOT_FOUND' },
    })
  })

  it('hides internal errors in production only', () => {
    const error = new Error('secret details')
    expect(createFormatError(true)(formatted, error)).toEqual({
      message: 'Internal server error',
      extensions: { code: 'INTERNAL_SERVER_ERROR' },
    })
    expect(createFormatError(false)(formatted, error)).toBe(formatted)
  })

  it('keeps expected errors as they are in production', () => {
    const userError = { message: 'bad', extensions: { code: 'BAD_USER_INPUT' } }
    expect(createFormatError(true)(userError, new Error('bad'))).toBe(userError)
  })
})
