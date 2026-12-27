import type { Prisma } from '../../generated/prisma/client.ts'
import { conflict, notNull } from '../errors.ts'
import type {
  BuildingResolvers,
  MutationResolvers,
  QueryResolvers,
} from '../generated/resolvers-types.ts'
import { currentCommittee } from './committees.ts'
import { assertNoDocuments, withStatus } from './documents.ts'
import { activePerson } from './personFields.ts'
import { projectOrder } from './projects.ts'

/** Loads units with their active owner and resident counts in the same query (no N+1). */
export const unitCountsInclude = {
  _count: {
    select: {
      owners: { where: activePerson },
      residents: { where: activePerson },
    },
  },
} as const satisfies Prisma.UnitInclude

export const buildingQueries: QueryResolvers = {
  buildings: (_parent, _args, { prisma }) => prisma.building.findMany({ orderBy: { name: 'asc' } }),
  building: (_parent, { id }, { prisma }) =>
    id
      ? prisma.building.findUnique({ where: { id } })
      : prisma.building.findFirst({ orderBy: { name: 'asc' } }),
}

export const buildingMutations: MutationResolvers = {
  createBuilding: (_parent, { input }, { prisma }) => prisma.building.create({ data: input }),
  updateBuilding: (_parent, { id, input }, { prisma }) =>
    prisma.building.update({
      where: { id },
      data: {
        name: notNull(input.name, 'name'),
        street: notNull(input.street, 'street'),
        city: notNull(input.city, 'city'),
        state: notNull(input.state, 'state'),
        zip: notNull(input.zip, 'zip'),
        phone: input.phone,
      },
    }),
  deleteBuilding: async (_parent, { id }, { prisma }) => {
    const [units, committees, projects] = await Promise.all([
      prisma.unit.count({ where: { buildingId: id } }),
      prisma.committee.count({ where: { buildingId: id } }),
      prisma.project.count({ where: { buildingId: id } }),
    ])
    if (units > 0 || committees > 0 || projects > 0) {
      throw conflict('This building has units, committees or projects. Delete or move them first.')
    }
    await assertNoDocuments(prisma, 'BUILDING', id)
    return prisma.building.delete({ where: { id } })
  },
}

export const Building: BuildingResolvers = {
  address: (building) => `${building.street}, ${building.city}, ${building.state} ${building.zip}`,
  units: (building, { floor }, { prisma }) =>
    prisma.unit.findMany({
      where: { buildingId: building.id, floor: floor ?? undefined },
      orderBy: { number: 'asc' },
      include: unitCountsInclude,
    }),
  committees: (building, { type }, { prisma }) =>
    prisma.committee.findMany({
      where: { buildingId: building.id, type: type ?? undefined },
      orderBy: [{ startDate: 'desc' }, { type: 'asc' }],
    }),
  committee: (building, { type, asOf }, { prisma }) =>
    currentCommittee(prisma, type, asOf ?? undefined, building.id),
  projects: (building, _args, { prisma }) =>
    prisma.project.findMany({
      where: { buildingId: building.id },
      orderBy: [...projectOrder],
    }),
  documents: async (building, { type, filterByStatus }, { documentsByResource }) =>
    withStatus(await documentsByResource('BUILDING', building.id), filterByStatus, type),
}
