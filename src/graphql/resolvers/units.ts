import type {
  CreatePersonInput,
  MutationResolvers,
  SavePersonUnitInput,
  QueryResolvers,
  UnitOwnerResolvers,
  UnitResidentResolvers,
  UnitResolvers,
} from '../generated/resolvers-types.ts'
import { balanceFields, balanceStatus, calculateBalanceCents } from '../../ledger/balance.ts'
import { badUserInput, conflict, notNull } from '../errors.ts'
import type { GraphQLContext } from '../context.ts'
import type { Prisma, PrismaClient } from '../../generated/prisma/client.ts'
import { assertNoDocuments, withStatus } from './documents.ts'
import type { UnitParent } from '../models.ts'
import { unitCountsInclude } from './buildings.ts'
import { activePerson, personFields, personStatusWhere } from './personFields.ts'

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
  if (personId != null && person == null) {
    const existing = await tx.person.findUnique({
      where: { id: personId },
      select: { archivedAt: true },
    })
    if (!existing) throw badUserInput('There is no person with this id.')
    if (existing.archivedAt) throw badUserInput('This person is archived. Unarchive them first.')
    return personId
  }
  if (person != null && personId == null) return (await tx.person.create({ data: person })).id
  throw badUserInput('Give exactly one of personId or person.')
}

/**
 * Adds unit links for savePerson: OWNER makes an ownership record, OWNER_RESIDENT an ownership
 * plus a residence (type OWNER), TENANT and OTHER a residence. Units the person is already linked
 * to are skipped. A fixed number of queries however many units: one lookup each for the units and
 * the existing links, then one createMany each for owners and residents.
 */
export async function addUnitLinks(
  tx: Prisma.TransactionClient,
  personId: string,
  units: readonly SavePersonUnitInput[],
): Promise<void> {
  if (units.length === 0) return
  const unitIds = units.map((unit) => unit.unitId)
  if (new Set(unitIds).size !== unitIds.length) {
    throw badUserInput('Each unit can be listed only once.')
  }
  const inUnits = { unitId: { in: unitIds } }
  const found = await tx.unit.findMany({ where: { id: { in: unitIds } }, select: { id: true } })
  if (found.length !== unitIds.length) throw badUserInput('One of the units does not exist.')
  const owned = await tx.unitOwner.findMany({
    where: { personId, ...inUnits },
    select: { unitId: true },
  })
  const lived = await tx.unitResident.findMany({
    where: { personId, ...inUnits },
    select: { unitId: true },
  })
  const linked = new Set([...owned, ...lived].map((link) => link.unitId))
  const toAdd = units.filter((unit) => !linked.has(unit.unitId))

  const owners = toAdd
    .filter((unit) => unit.relation === 'OWNER' || unit.relation === 'OWNER_RESIDENT')
    .map((unit) => ({ personId, unitId: unit.unitId, ownerSince: unit.since ?? null }))
  const residents = toAdd
    .filter((unit) => unit.relation !== 'OWNER')
    .map((unit) => ({
      personId,
      unitId: unit.unitId,
      residentSince: unit.since ?? null,
      type: unit.relation === 'OWNER_RESIDENT' ? ('OWNER' as const) : unit.relation,
    }))
  if (owners.length > 0) await tx.unitOwner.createMany({ data: owners })
  if (residents.length > 0) await tx.unitResident.createMany({ data: residents })
}

export const unitQueries: QueryResolvers = {
  units: (_parent, { floor }, { prisma }) =>
    prisma.unit.findMany({
      where: floor == null ? {} : { floor },
      orderBy: { number: 'asc' },
      include: unitCountsInclude,
    }),
  unit: async (_parent, { number, buildingId }, { prisma }) => {
    if (buildingId) {
      return prisma.unit.findUnique({ where: { buildingId_number: { buildingId, number } } })
    }
    const units = await prisma.unit.findMany({ where: { number }, take: 2 })
    if (units.length > 1) {
      throw badUserInput(`Several buildings have a unit ${number}. Give buildingId.`)
    }
    return units[0] ?? null
  },
}

export const unitMutations: MutationResolvers = {
  createUnit: async (_parent, { input }, { prisma }) => {
    const building = await prisma.building.findUnique({
      where: { id: input.buildingId },
      select: { id: true },
    })
    if (!building) throw badUserInput('There is no building with this id.')
    return prisma.unit.create({ data: input })
  },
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

/**
 * Active owner and resident counts. Lists load them with the units (`unitCountsInclude`); a unit
 * from elsewhere gets one query, which Prisma batches across a list.
 */
async function countsOf(unit: UnitParent, prisma: PrismaClient) {
  if (unit._count) return unit._count
  const counted = await prisma.unit.findUniqueOrThrow({
    where: { id: unit.id },
    select: unitCountsInclude,
  })
  return counted._count
}

export const Unit: UnitResolvers = {
  owners: async (unit, { filterByStatus }, { prisma }) =>
    (await prisma.unit.findUnique({ where: { id: unit.id } }).owners({
      where: { person: personStatusWhere(filterByStatus) },
      orderBy: [{ ownerSince: 'asc' }, { createdAt: 'asc' }],
    })) ?? [],
  residents: async (unit, { filterByStatus }, { prisma }) =>
    (await prisma.unit.findUnique({ where: { id: unit.id } }).residents({
      where: { person: personStatusWhere(filterByStatus) },
      orderBy: residentOrder,
    })) ?? [],
  tenants: async (unit, { filterByStatus }, { prisma }) =>
    (await prisma.unit.findUnique({ where: { id: unit.id } }).residents({
      where: { type: 'TENANT', person: personStatusWhere(filterByStatus) },
      orderBy: residentOrder,
    })) ?? [],
  transactions: async (unit, { year, personId }, { prisma, access }) => {
    if (!(await access.canReadUnit(unit.id))) return []
    return (
      (await prisma.unit.findUnique({ where: { id: unit.id } }).transactions({
        where: { year: year ?? undefined, personId: personId ?? undefined },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      })) ?? []
    )
  },
  documents: async (unit, { filterByStatus }, { documentsByResource, access }) =>
    (await access.canReadUnit(unit.id))
      ? withStatus(await documentsByResource('UNIT', unit.id), filterByStatus)
      : [],
  balanceCents: (unit, _args, context) => readableBalanceCents(unit.id, context),
  balanceStatus: async (unit, _args, context) => {
    const cents = await readableBalanceCents(unit.id, context)
    return cents === null ? null : balanceStatus(cents)
  },
  building: (unit, _args, { prisma }) =>
    prisma.building.findUniqueOrThrow({ where: { id: unit.buildingId } }),
  ownerCount: async (unit, _args, { prisma }) => (await countsOf(unit, prisma)).owners,
  residentCount: async (unit, _args, { prisma }) => (await countsOf(unit, prisma)).residents,
  tenantCount: async (unit, _args, { prisma }) =>
    (
      (await prisma.unit
        .findUnique({ where: { id: unit.id } })
        .residents({ where: { type: 'TENANT', ...activePerson }, select: { id: true } })) ?? []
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
