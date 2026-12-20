import type { ApolloServerPlugin } from '@apollo/server'
import { GraphQLError, Kind, type DocumentNode, type SelectionSetNode } from 'graphql'
import type { GraphQLContext } from './context.ts'

const PUBLIC_ROOT_FIELDS = new Set([
  'login',
  'redeemSignInLink',
  'announcements',
  'announcement',
  '__schema',
  '__type',
  '__typename',
])

export function rootFieldNames(selectionSet: SelectionSetNode, document: DocumentNode): string[] {
  return selectionSet.selections.flatMap((selection) => {
    if (selection.kind === Kind.FIELD) return [selection.name.value]
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      return rootFieldNames(selection.selectionSet, document)
    }
    const fragment = document.definitions.find(
      (definition) =>
        definition.kind === Kind.FRAGMENT_DEFINITION &&
        definition.name.value === selection.name.value,
    )
    return fragment?.kind === Kind.FRAGMENT_DEFINITION
      ? rootFieldNames(fragment.selectionSet, document)
      : []
  })
}

/** Mutations anyone may run; every other mutation needs an admin account. */
const OPEN_MUTATIONS = new Set(['login', 'redeemSignInLink'])

/**
 * Checks every operation before any resolver runs:
 * - UNAUTHENTICATED when it asks for a non-public field without a valid token
 * - FORBIDDEN when it is a mutation (other than login) and the caller isn't an admin account.
 *   Sign-in link guests can view everything but change nothing.
 */
export const authPlugin: ApolloServerPlugin<GraphQLContext> = {
  requestDidStart() {
    return Promise.resolve({
      didResolveOperation({ contextValue, operation, document }) {
        if (!operation) return Promise.resolve()
        const fields = rootFieldNames(operation.selectionSet, document)
        const user = contextValue.currentUser
        if (user) {
          const changesData =
            operation.operation === 'mutation' && fields.some((name) => !OPEN_MUTATIONS.has(name))
          if (changesData && !user.isAdmin) {
            throw new GraphQLError('Only admins can make changes.', {
              extensions: { code: 'FORBIDDEN', http: { status: 403 } },
            })
          }
          return Promise.resolve()
        }
        const needsAuth = fields.some((name) => !PUBLIC_ROOT_FIELDS.has(name))
        if (needsAuth) {
          throw new GraphQLError(
            'Authentication required. Log in and send the token as "Authorization: Bearer <token>".',
            {
              extensions: { code: 'UNAUTHENTICATED', http: { status: 401 } },
            },
          )
        }
        return Promise.resolve()
      },
    })
  },
}
