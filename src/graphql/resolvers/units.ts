import type {
  CreatePersonInput,
  MutationResolvers,
  QueryResolvers,
  UnitOwnerResolvers,
  UnitResidentResolvers,
  UnitResolvers,
} from '../generated/resolvers-types.ts'
import { balanceFields, balanceStatus, calculateBalanceCents } from '../../ledger/balance.ts'
import { badUserInput, conflict, notNull } from '../errors.ts'
import type { GraphQLContext } from '../context.ts'
import type { Prisma, PrismaClient } from '../../generated/prisma/client.ts'
import { assertNoDocuments } from './documents.ts'
import { personFields } from './personFields.ts'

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

/** The unit's balance, or null when the caller may not see it. */
async function readableBalanceCents(
  unitId: string,
  { prisma, access }: GraphQLContext,
): Promise<number | null> {
  if (!(await access.canReadUnit(unitId))) return null
  return calculateBalanceCents(
    (await prisma.unit
      .findUnique({ where: { id: unitId } })
      .transactions({ select: balanceFields })) ?? [],
  )
}

/** Owner and resident counts in one query; Prisma batches it across a list of units. */
async function countsOf(unitId: string, prisma: PrismaClient) {
  const unit = await prisma.unit.findUniqueOrThrow({
    where: { id: unitId },
    select: { _count: { select: { owners: true, residents: true } } },
  })
  return unit._count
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
  transactions: async (unit, { year, personId }, { prisma, access }) => {
    if (!(await access.canReadUnit(unit.id))) return []
    return (
      (await prisma.unit.findUnique({ where: { id: unit.id } }).transactions({
        where: { year: year ?? undefined, personId: personId ?? undefined },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      })) ?? []
    )
  },
  documents: async (unit, _args, { documentsByResource, access }) =>
    (await access.canReadUnit(unit.id)) ? documentsByResource('UNIT', unit.id) : [],
  balanceCents: (unit, _args, context) => readableBalanceCents(unit.id, context),
  balanceStatus: async (unit, _args, context) => {
    const cents = await readableBalanceCents(unit.id, context)
    return cents === null ? null : balanceStatus(cents)
  },
  ownerCount: async (unit, _args, { prisma }) => (await countsOf(unit.id, prisma)).owners,
  residentCount: async (unit, _args, { prisma }) => (await countsOf(unit.id, prisma)).residents,
  tenantCount: async (unit, _args, { prisma }) =>
    (
      (await prisma.unit
        .findUnique({ where: { id: unit.id } })
        .residents({ where: { type: 'TENANT' }, select: { id: true } })) ?? []
    ).length,
}

interface Link {
  unitId: string
  personId: string
}

const unitOf = (link: Link, prisma: PrismaClient) =>
  prisma.unit.findUniqueOrThrow({ where: { id: link.unitId } })

// Shared by UnitOwner and UnitResident: the person's and unit's details on the link itself.
const linkFields = {
  ...personFields,
  unit: (link: Link, _args: unknown, { prisma }: GraphQLContext) => unitOf(link, prisma),
  unitNumber: async (link: Link, _args: unknown, { prisma }: GraphQLContext) =>
    (await unitOf(link, prisma)).number,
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
