import type { PrismaClient } from '../../generated/prisma/client.ts'
import type { GraphQLContext } from '../context.ts'

interface PersonLink {
  personId: string
}

const personOf = (link: PersonLink, prisma: PrismaClient) =>
  prisma.person.findUniqueOrThrow({ where: { id: link.personId } })

/**
 * The linked person's details on a link record (owner, resident, role assignment), so clients
 * don't have to go through `person`. Prisma batches these findUnique lookups, so lists don't
 * cause N+1 queries.
 */
export const personFields = {
  person: (link: PersonLink, _args: unknown, { prisma }: GraphQLContext) => personOf(link, prisma),
  name: async (link: PersonLink, _args: unknown, { prisma }: GraphQLContext) =>
    (await personOf(link, prisma)).name,
  email: async (link: PersonLink, _args: unknown, { prisma }: GraphQLContext) =>
    (await personOf(link, prisma)).email,
  phone: async (link: PersonLink, _args: unknown, { prisma }: GraphQLContext) =>
    (await personOf(link, prisma)).phone,
  photoUrl: async (link: PersonLink, _args: unknown, { prisma }: GraphQLContext) =>
    (await personOf(link, prisma)).photoUrl,
}
