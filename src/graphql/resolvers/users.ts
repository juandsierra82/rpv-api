import type {
  MutationResolvers,
  QueryResolvers,
  UserResolvers,
} from '../generated/resolvers-types.ts'
import { notNull } from '../errors.ts'

export const userQueries: QueryResolvers = {
  users: (_parent, _args, { prisma, access }) => {
    access.requireAdmin()
    return prisma.user.findMany({ orderBy: { email: 'asc' } })
  },
  user: (_parent, { id }, { prisma, access }) => {
    access.requireAdmin()
    return prisma.user.findUnique({ where: { id } })
  },
}

export const userMutations: MutationResolvers = {
  createUser: (_parent, { input }, { prisma }) =>
    prisma.user.create({
      data: {
        email: input.email,
        name: input.name,
        isAdmin: input.isAdmin ?? undefined,
        personId: input.personId,
      },
    }),
  updateUser: (_parent, { id, input }, { prisma }) =>
    prisma.user.update({
      where: { id },
      data: {
        email: notNull(input.email, 'email'),
        name: input.name,
        isAdmin: notNull(input.isAdmin, 'isAdmin'),
        personId: input.personId,
      },
    }),
  deleteUser: (_parent, { id }, { prisma }) => prisma.user.delete({ where: { id } }),
}

export const User: UserResolvers = {
  person: (user, _args, { prisma }) =>
    user.personId ? prisma.person.findUnique({ where: { id: user.personId } }) : null,
}
