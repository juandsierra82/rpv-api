import { GraphQLError } from 'graphql'
import type {
  SignInLinkResolvers,
  CurrentUserResolvers,
  MutationResolvers,
  QueryResolvers,
} from '../generated/resolvers-types.ts'
import { badUserInput } from '../errors.ts'
import { SIGN_IN_LINK_MAX_USES } from '../../auth/signInLinks.ts'

const EMAIL = /^[^\s@]+@[^\s@]+$/

const unauthenticated = (message: string) =>
  new GraphQLError(message, { extensions: { code: 'UNAUTHENTICATED', http: { status: 401 } } })

export const authQueries: QueryResolvers = {
  me: (_parent, _args, { currentUser }) => currentUser,
  signInLinks: (_parent, _args, { prisma, access }) => {
    access.requireAdminAccount()
    return prisma.signInLink.findMany({ orderBy: { createdAt: 'desc' }, take: 100 })
  },
}

export const authMutations: MutationResolvers = {
  login: async (_parent, { email }, { authService }) => {
    if (!authService.login) {
      throw new GraphQLError('Login is handled by the identity provider, not this API.', {
        extensions: { code: 'FORBIDDEN' },
      })
    }
    if (!EMAIL.test(email)) throw badUserInput('A valid email address is required.')
    const result = await authService.login(email)
    if (!result) throw unauthenticated('This email has no account. Ask an admin for an invitation.')
    return result
  },

  createSignInLink: async (_parent, { input }, { prisma, access, signInLinks, currentUser }) => {
    access.requireAdminAccount()
    if (!currentUser) throw unauthenticated('Authentication required.')
    if (input.recipientEmail != null && !EMAIL.test(input.recipientEmail)) {
      throw badUserInput('recipientEmail must be a valid email address.')
    }
    const maxUses = input.maxUses ?? 1
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > SIGN_IN_LINK_MAX_USES) {
      throw badUserInput(
        `maxUses must be a whole number from 1 to ${String(SIGN_IN_LINK_MAX_USES)}.`,
      )
    }
    const { id, url } = await signInLinks.create({
      createdById: currentUser.id,
      recipientEmail: input.recipientEmail,
      note: input.note,
      maxUses,
    })
    return { url, link: await prisma.signInLink.findUniqueOrThrow({ where: { id } }) }
  },
  redeemSignInLink: async (_parent, { token }, { signInLinks }) => {
    const session = await signInLinks.redeem(token)
    if (!session) {
      throw unauthenticated(
        'This link is not valid. It may have expired or been used as many times as it allows.',
      )
    }
    return session
  },
  revokeSignInLink: (_parent, { id }, { prisma, access }) => {
    access.requireAdminAccount()
    return prisma.signInLink.update({ where: { id }, data: { revokedAt: new Date() } })
  },
}

export const CurrentUser: CurrentUserResolvers = {
  readsEverything: (user) => user.isAdmin || user.readsEverything === true,
  signedInWithLink: (user) => user.signInLinkId !== undefined,
}

export const SignInLink: SignInLinkResolvers = {
  createdBy: (link, _args, { prisma }) =>
    link.createdById ? prisma.user.findUnique({ where: { id: link.createdById } }) : null,
  isActive: (link) => link.revokedAt === null && link.expiresAt.getTime() > Date.now(),
}
