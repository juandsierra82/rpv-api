import type {
  MutationResolvers,
  QueryResolvers,
  UnitOwnerResolvers,
  UnitResidentResolvers,
  UnitResolvers,
} from '../generated/resolvers-types.ts'
import { notNull } from '../errors.ts'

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
  deleteUnit: (_parent, { id }, { prisma }) => prisma.unit.delete({ where: { id } }),

  addUnitOwner: (_parent, { input }, { prisma }) => prisma.unitOwner.create({ data: input }),
  updateUnitOwner: (_parent, { id, ownerSince }, { prisma }) =>
    prisma.unitOwner.update({ where: { id }, data: { ownerSince } }),
  removeUnitOwner: (_parent, { id }, { prisma }) => prisma.unitOwner.delete({ where: { id } }),

  addUnitResident: (_parent, { input }, { prisma }) => prisma.unitResident.create({ data: input }),
  updateUnitResident: (_parent, { id, residentSince }, { prisma }) =>
    prisma.unitResident.update({ where: { id }, data: { residentSince } }),
  removeUnitResident: (_parent, { id }, { prisma }) =>
    prisma.unitResident.delete({ where: { id } }),
}

export const Unit: UnitResolvers = {
  owners: async (unit, _args, { prisma }) =>
    (await prisma.unit
      .findUnique({ where: { id: unit.id } })
      .owners({ orderBy: { ownerSince: 'asc' } })) ?? [],
  residents: async (unit, _args, { prisma }) =>
    (await prisma.unit
      .findUnique({ where: { id: unit.id } })
      .residents({ orderBy: { residentSince: 'asc' } })) ?? [],
}

export const UnitOwner: UnitOwnerResolvers = {
  unit: (owner, _args, { prisma }) =>
    prisma.unit.findUniqueOrThrow({ where: { id: owner.unitId } }),
  person: (owner, _args, { prisma }) =>
    prisma.person.findUniqueOrThrow({ where: { id: owner.personId } }),
}

export const UnitResident: UnitResidentResolvers = {
  unit: (resident, _args, { prisma }) =>
    prisma.unit.findUniqueOrThrow({ where: { id: resident.unitId } }),
  person: (resident, _args, { prisma }) =>
    prisma.person.findUniqueOrThrow({ where: { id: resident.personId } }),
  isOwner: async (resident, _args, { prisma }) => {
    const ownership = await prisma.unitOwner.findUnique({
      where: { unitId_personId: { unitId: resident.unitId, personId: resident.personId } },
      select: { id: true },
    })
    return ownership !== null
  },
}
