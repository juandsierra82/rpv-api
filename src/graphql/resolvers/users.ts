import type {
  MutationResolvers,
  QueryResolvers,
  UserResolvers,
} from '../generated/resolvers-types.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import { conflict, notNull } from '../errors.ts'

/** Deletes an account, or CONFLICT when it wrote notes: those need their author. */
export async function deleteAccount(tx: Prisma.TransactionClient, id: string) {
  try {
    return await tx.user.delete({ where: { id } })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
      throw conflict(
        'This account wrote notes, so it cannot be deleted. Delete its notes first, or make it a non-admin instead.',
      )
    }
    throw error
  }
}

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
  deleteUser: (_parent, { id }, { prisma }) => deleteAccount(prisma, id),
}

export const User: UserResolvers = {
  person: (user, _args, { prisma }) =>
    user.personId ? prisma.person.findUnique({ where: { id: user.personId } }) : null,
}
