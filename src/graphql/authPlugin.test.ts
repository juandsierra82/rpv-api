import { GraphQLError, parse, type OperationDefinitionNode } from 'graphql'
import { describe, expect, it } from 'vitest'
import type { AuthUser } from '../auth/authService.ts'
import { mockContext, mockPrisma } from '../test/helpers.ts'
import { authPlugin, rootFieldNames } from './authPlugin.ts'

const resident: AuthUser = {
  id: 'u1',
  name: 'Jane',
  email: 'jane@example.com',
  isAdmin: false,
  personId: 'p1',
}
const admin: AuthUser = { ...resident, isAdmin: true }
const guest: AuthUser = {
  ...resident,
  isAdmin: false,
  readsEverything: true,
  personId: null,
  signInLinkId: 'l1',
}

async function check(query: string, currentUser: AuthUser | null): Promise<string | undefined> {
  const document = parse(query)
  const operation = document.definitions[0] as OperationDefinitionNode
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  const hooks = (await authPlugin.requestDidStart!({} as never))!
  try {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    await hooks.didResolveOperation!({
      contextValue: mockContext(mockPrisma(), { currentUser }),
      operation,
      document,
    } as never)
    return undefined
  } catch (error) {
    if (error instanceof GraphQLError) return error.extensions.code as string
    throw error
  }
}

describe('authPlugin', () => {
  it('lets anyone use public fields', async () => {
    await expect(check('{ announcements { id } }', null)).resolves.toBeUndefined()
    await expect(
      check('mutation { login(email: "a@b.c") { token } }', null),
    ).resolves.toBeUndefined()
    await expect(
      check('mutation { redeemSignInLink(token: "t") { token } }', null),
    ).resolves.toBeUndefined()
  })

  it('is UNAUTHENTICATED for anything else without a token', async () => {
    await expect(check('{ units { id } }', null)).resolves.toBe('UNAUTHENTICATED')
    await expect(check('{ announcements { id } units { id } }', null)).resolves.toBe(
      'UNAUTHENTICATED',
    )
    await expect(check('mutation { deleteUnit(id: "x") { id } }', null)).resolves.toBe(
      'UNAUTHENTICATED',
    )
  })

  it('lets any signed-in user query', async () => {
    await expect(check('{ units { id } }', resident)).resolves.toBeUndefined()
  })

  it('is FORBIDDEN for mutations unless the caller is an admin account', async () => {
    const mutation =
      'mutation { createAnnouncement(input: { date: "2027-01-01", title: "t", body: "b" }) { id } }'
    await expect(check(mutation, resident)).resolves.toBe('FORBIDDEN')
    await expect(check(mutation, guest)).resolves.toBe('FORBIDDEN')
    await expect(check(mutation, admin)).resolves.toBeUndefined()
  })

  it('looks inside fragments, and a hidden mutation next to login is still FORBIDDEN', async () => {
    const query = `mutation { login(email: "a@b.c") { token } ...F }
      fragment F on Mutation { deleteUser(id: "x") { id } }`
    await expect(check(query, resident)).resolves.toBe('FORBIDDEN')
    await expect(
      check('mutation { login(email: "a@b.c") { token } }', resident),
    ).resolves.toBeUndefined()
  })

  it('rootFieldNames follows inline and named fragments', () => {
    const document = parse(
      '{ me { id } ... on Query { units { id } } ...F } fragment F on Query { board { id } }',
    )
    const operation = document.definitions[0] as OperationDefinitionNode
    expect(rootFieldNames(operation.selectionSet, document)).toEqual(['me', 'units', 'board'])
  })
})
