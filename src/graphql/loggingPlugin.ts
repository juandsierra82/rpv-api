import type { ApolloServerPlugin } from '@apollo/server'
import { unwrapResolverError } from '@apollo/server/errors'
import type { GraphQLFormattedError } from 'graphql'
import { logError } from '../logging/requestLogger.ts'
import { rootFieldNames } from './authPlugin.ts'
import type { GraphQLContext } from './context.ts'
import { knownPrismaError } from './errors.ts'

function describeError(error: GraphQLFormattedError): string {
  const code = error.extensions?.code
  return `${typeof code === 'string' ? code : 'ERROR'} "${error.message}"`
}

/** Records the operation and its result for the request log, and logs the stack of unexpected errors. */
export const loggingPlugin: ApolloServerPlugin<GraphQLContext> = {
  requestDidStart() {
    return Promise.resolve({
      didResolveOperation({ contextValue, operation, document }) {
        if (!operation) return Promise.resolve()
        const fields = rootFieldNames(operation.selectionSet, document).join(' ')
        contextValue.requestLog.operation = [
          operation.operation,
          operation.name?.value,
          `{ ${fields} }`,
        ]
          .filter(Boolean)
          .join(' ')
        return Promise.resolve()
      },

      didEncounterErrors({ errors }) {
        for (const error of errors) {
          const original = unwrapResolverError(error)
          if (error.extensions.code === undefined && !knownPrismaError(original)) {
            logError(`GraphQL error: ${error.message}`, original)
          }
        }
        return Promise.resolve()
      },

      willSendResponse({ contextValue, response }) {
        const errors =
          response.body.kind === 'single' ? response.body.singleResult.errors : undefined
        contextValue.requestLog.result = errors?.length
          ? errors.map(describeError).join(', ')
          : 'ok'
        return Promise.resolve()
      },
    })
  },
}
