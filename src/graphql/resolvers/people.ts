import type {
  MutationResolvers,
  PersonResolvers,
  QueryResolvers,
} from '../generated/resolvers-types.ts'
import { notNull } from '../errors.ts'
import { assertNoDocuments } from './documents.ts'
import { ownedUnitNumbers, residenceUnitNumbers } from './personFields.ts'
import { personRoleFields } from './roles.ts'

export const personQueries: QueryResolvers = {
  people: (_parent, _args, { prisma }) => prisma.person.findMany({ orderBy: { name: 'asc' } }),
  person: (_parent, { id }, { prisma }) => prisma.person.findUnique({ where: { id } }),
}

export const personMutations: MutationResolvers = {
  createPerson: (_parent, { input }, { prisma }) => prisma.person.create({ data: input }),
  updatePerson: (_parent, { id, input }, { prisma }) =>
    prisma.person.update({
      where: { id },
      data: {
        name: notNull(input.name, 'name'),
        email: input.email,
        phone: input.phone,
        photoUrl: input.photoUrl,
      },
    }),
  deletePerson: async (_parent, { id }, { prisma }) => {
    await assertNoDocuments(prisma, 'PERSON', id)
    return prisma.person.delete({ where: { id } })
  },
}

// Relation fields use findUnique(...).relation() so Prisma batches the lookups for lists (no N+1).
export const Person: PersonResolvers = {
  ...personRoleFields,
  isOwner: async (person, _args, { prisma }) =>
    (await ownedUnitNumbers(person.id, prisma)).length > 0,
  isTenant: async (person, _args, { prisma }) =>
    (
      (await prisma.person
        .findUnique({ where: { id: person.id } })
        .residences({ where: { type: 'TENANT' }, select: { id: true }, take: 1 })) ?? []
    ).length > 0,
  ownedUnitNumbers: (person, _args, { prisma }) => ownedUnitNumbers(person.id, prisma),
  residenceUnitNumbers: (person, _args, { prisma }) => residenceUnitNumbers(person.id, prisma),
  user: (person, _args, { prisma, access }) =>
    access.canReadPerson(person.id)
      ? prisma.user.findUnique({ where: { personId: person.id } })
      : null,
  ownerships: async (person, _args, { prisma }) =>
    (await prisma.person
      .findUnique({ where: { id: person.id } })
      .ownerships({ orderBy: { ownerSince: 'asc' } })) ?? [],
  residences: async (person, _args, { prisma }) =>
    (await prisma.person
      .findUnique({ where: { id: person.id } })
      .residences({ orderBy: { residentSince: 'asc' } })) ?? [],
  documents: (person, _args, { documentsByResource, access }) =>
    access.canReadPerson(person.id) ? documentsByResource('PERSON', person.id) : [],
}
