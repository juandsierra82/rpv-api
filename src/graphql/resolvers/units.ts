import type {
  CreatePersonInput,
  MutationResolvers,
  QueryResolvers,
  UnitOwnerResolvers,
  UnitResidentResolvers,
  UnitResolvers,
} from '../generated/resolvers-types.ts'
import { balanceFields, calculateBalanceCents } from '../../ledger/balance.ts'
import { badUserInput, conflict, notNull } from '../errors.ts'
import type { GraphQLContext } from '../context.ts'
import type { Prisma, PrismaClient } from '../../generated/prisma/client.ts'
import { assertNoDocuments } from './documents.ts'

const residentOrder: Prisma.UnitResidentOrderByWithRelationInput[] = [
  { residentSince: 'asc' },
  { createdAt: 'asc' },
]

/** An existing person's id, or the id of the person created from `person`. Exactly one must be given. */
async function resolvePersonId(
  tx: Prisma.TransactionClient,
  personId: string | null | undefined,
  person: CreatePersonInput | null | undefined,
): Promise<string> {
  if (personId != null && person == null) return personId
  if (person != null && personId == null) return (await tx.person.create({ data: person })).id
  throw badUserInput('Give exactly one of personId or person.')
}

export const unitQueries: QueryResolvers = {
  units: (_parent, { floor }, { prisma }) =>
    prisma.unit.findMany({
      where: floor == null ? {} : { floor },
      orderBy: { number: 'asc' },
    }),
  unit: (_parent, { number }, { prisma }) => prisma.unit.findUnique({ where: { number } }),
}

export const unitMutations: MutationResolvers = {
  createUnit: (_parent, { input }, { prisma }) => prisma.unit.create({ data: input }),
  updateUnit: (_parent, { id, input }, { prisma }) =>
    prisma.unit.update({
      where: { id },
      data: { number: notNull(input.number, 'number'), floor: notNull(input.floor, 'floor') },
    }),
  deleteUnit: async (_parent, { id }, { prisma }) => {
    if ((await prisma.unitTransaction.count({ where: { unitId: id } })) > 0) {
      throw conflict('This unit has ledger entries. Delete them before deleting the unit.')
    }
    await assertNoDocuments(prisma, 'UNIT', id)
    return prisma.unit.delete({ where: { id } })
  },

  addUnitOwner: (_parent, { input: { person, personId, ...owner } }, { prisma }) =>
    prisma.$transaction(async (tx) =>
      tx.unitOwner.create({
        data: { ...owner, personId: await resolvePersonId(tx, personId, person) },
      }),
    ),
  updateUnitOwner: (_parent, { id, ownerSince }, { prisma }) =>
    prisma.unitOwner.update({ where: { id }, data: { ownerSince } }),
  removeUnitOwner: (_parent, { id }, { prisma }) => prisma.unitOwner.delete({ where: { id } }),

  addUnitResident: (_parent, { input: { person, personId, ...resident } }, { prisma }) =>
    prisma.$transaction(async (tx) =>
      tx.unitResident.create({
        data: { ...resident, personId: await resolvePersonId(tx, personId, person) },
      }),
    ),
  updateUnitResident: (_parent, { id, residentSince, type }, { prisma }) =>
    prisma.unitResident.update({
      where: { id },
      data: {
        residentSince,
        type: notNull(type, 'type'),
      },
    }),
  removeUnitResident: (_parent, { id }, { prisma }) =>
    prisma.unitResident.delete({ where: { id } }),
}

export const Unit: UnitResolvers = {
  owners: async (unit, _args, { prisma }) =>
    (await prisma.unit
      .findUnique({ where: { id: unit.id } })
      .owners({ orderBy: [{ ownerSince: 'asc' }, { createdAt: 'asc' }] })) ?? [],
  residents: async (unit, _args, { prisma }) =>
    (await prisma.unit
      .findUnique({ where: { id: unit.id } })
      .residents({ orderBy: residentOrder })) ?? [],
  tenants: async (unit, _args, { prisma }) =>
    (await prisma.unit
      .findUnique({ where: { id: unit.id } })
      .residents({ where: { type: 'TENANT' }, orderBy: residentOrder })) ?? [],
  transactions: async (unit, { year, personId }, { prisma }) =>
    (await prisma.unit.findUnique({ where: { id: unit.id } }).transactions({
      where: { year: year ?? undefined, personId: personId ?? undefined },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    })) ?? [],
  documents: (unit, _args, { documentsByResource }) => documentsByResource('UNIT', unit.id),
  balanceCents: async (unit, _args, { prisma }) =>
    calculateBalanceCents(
      (await prisma.unit
        .findUnique({ where: { id: unit.id } })
        .transactions({ select: balanceFields })) ?? [],
    ),
}

interface Link {
  unitId: string
  personId: string
}

const unitOf = (link: Link, prisma: PrismaClient) =>
  prisma.unit.findUniqueOrThrow({ where: { id: link.unitId } })
const personOf = (link: Link, prisma: PrismaClient) =>
  prisma.person.findUniqueOrThrow({ where: { id: link.personId } })

// Shared by UnitOwner and UnitResident: the person's and unit's details on the link itself.
// Prisma batches these findUnique lookups, so lists don't cause N+1 queries.
const linkFields = {
  unit: (link: Link, _args: unknown, { prisma }: GraphQLContext) => unitOf(link, prisma),
  unitNumber: async (link: Link, _args: unknown, { prisma }: GraphQLContext) =>
    (await unitOf(link, prisma)).number,
  person: (link: Link, _args: unknown, { prisma }: GraphQLContext) => personOf(link, prisma),
  name: async (link: Link, _args: unknown, { prisma }: GraphQLContext) =>
    (await personOf(link, prisma)).name,
  email: async (link: Link, _args: unknown, { prisma }: GraphQLContext) =>
    (await personOf(link, prisma)).email,
  phone: async (link: Link, _args: unknown, { prisma }: GraphQLContext) =>
    (await personOf(link, prisma)).phone,
  photoUrl: async (link: Link, _args: unknown, { prisma }: GraphQLContext) =>
    (await personOf(link, prisma)).photoUrl,
}

export const UnitOwner: UnitOwnerResolvers = {
  ...linkFields,
  isResident: async (owner, _args, { prisma }) =>
    (await prisma.unitResident.findUnique({
      where: { unitId_personId: { unitId: owner.unitId, personId: owner.personId } },
      select: { id: true },
    })) !== null,
}

export const UnitResident: UnitResidentResolvers = {
  ...linkFields,
  isOwner: async (resident, _args, { prisma }) =>
    (await prisma.unitOwner.findUnique({
      where: { unitId_personId: { unitId: resident.unitId, personId: resident.personId } },
      select: { id: true },
    })) !== null,
}
