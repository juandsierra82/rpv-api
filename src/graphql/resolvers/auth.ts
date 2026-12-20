import { GraphQLError } from 'graphql'
import type { MutationResolvers, QueryResolvers } from '../generated/resolvers-types.ts'
import { badUserInput } from '../errors.ts'

const EMAIL = /^[^\s@]+@[^\s@]+$/

export const authQueries: QueryResolvers = {
  me: (_parent, _args, { currentUser }) => currentUser,
}

export const authMutations: MutationResolvers = {
  login: (_parent, { email }, { authService }) => {
    if (!authService.login) {
      throw new GraphQLError('Login is handled by the identity provider, not this API.', {
        extensions: { code: 'FORBIDDEN' },
      })
    }
    if (!EMAIL.test(email)) throw badUserInput('A valid email address is required.')
    return authService.login(email)
  },
}
