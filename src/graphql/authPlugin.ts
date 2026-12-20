import type { ApolloServerPlugin } from '@apollo/server'
import { GraphQLError, Kind, type DocumentNode, type SelectionSetNode } from 'graphql'
import type { GraphQLContext } from './context.ts'

const PUBLIC_ROOT_FIELDS = new Set([
  'login',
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

/** Rejects the whole operation with UNAUTHENTICATED when it asks for a non-public field without a valid token. */
export const authPlugin: ApolloServerPlugin<GraphQLContext> = {
  requestDidStart() {
    return Promise.resolve({
      didResolveOperation({ contextValue, operation, document }) {
        if (contextValue.currentUser || !operation) return Promise.resolve()
        const needsAuth = rootFieldNames(operation.selectionSet, document).some(
          (name) => !PUBLIC_ROOT_FIELDS.has(name),
        )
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
