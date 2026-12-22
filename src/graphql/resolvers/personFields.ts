import type { Person, Prisma, PrismaClient } from '../../generated/prisma/client.ts'
import type { PersonStatus } from '../generated/resolvers-types.ts'
import type { GraphQLContext } from '../context.ts'
import { fileUrl } from '../fileUrl.ts'

/**
 * The people a list includes, by archive status (`filterByStatus`, default ACTIVE). Used inside
 * the list's own query (e.g. `where: { person: personStatusWhere(status) }`), so archived rows are
 * filtered by the database and never loaded.
 */
export function personStatusWhere(
  status: PersonStatus | null | undefined,
): Prisma.PersonWhereInput {
  switch (status ?? 'ACTIVE') {
    case 'ACTIVE':
      return { archivedAt: null }
    case 'ARCHIVED':
      return { archivedAt: { not: null } }
    case 'ALL':
      return {}
  }
}

/** Only links (unit owners, residents, roles) of people who aren't archived. */
export const activePerson = { person: { archivedAt: null } } as const

interface PersonLink {
  personId: string
  /** Set when the list loaded the person with the link (no extra query). */
  person?: Person
}

const personOf = (link: PersonLink, prisma: PrismaClient) =>
  link.person
    ? Promise.resolve(link.person)
    : prisma.person.findUniqueOrThrow({ where: { id: link.personId } })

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
  photoUrl: async (link: PersonLink, _args: unknown, { prisma, apiUrl }: GraphQLContext) =>
    fileUrl((await personOf(link, prisma)).photoUrl, apiUrl),
}

/** Numbers of the units a person owns, sorted. Prisma batches these lookups across a list. */
export async function ownedUnitNumbers(personId: string, prisma: PrismaClient): Promise<string[]> {
  const ownerships = await prisma.person
    .findUnique({ where: { id: personId } })
    .ownerships({ select: { unit: { select: { number: true } } } })
  return (ownerships ?? []).map((ownership) => ownership.unit.number).sort()
}

/** Numbers of the units a person lives in (as owner, tenant or other), sorted. */
export async function residenceUnitNumbers(
  personId: string,
  prisma: PrismaClient,
): Promise<string[]> {
  const residences = await prisma.person
    .findUnique({ where: { id: personId } })
    .residences({ select: { unit: { select: { number: true } } } })
  return [...new Set((residences ?? []).map((residence) => residence.unit.number))].sort()
}
