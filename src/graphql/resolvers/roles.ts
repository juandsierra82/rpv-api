import type { Prisma, PrismaClient, Role as RoleModel } from '../../generated/prisma/client.ts'
import type { GraphQLContext } from '../context.ts'
import { badUserInput, conflict, notNull } from '../errors.ts'
import type {
  MutationResolvers,
  QueryResolvers,
  RoleAssignmentResolvers,
  RoleResolvers,
} from '../generated/resolvers-types.ts'
import { personFields } from './personFields.ts'

interface ServicePeriod {
  serviceStart: Date | null
  serviceEnd: Date | null
}

/** Today's date at UTC midnight, the way @db.Date values come back from Prisma. */
function today(): Date {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

/** Assignments whose service includes `day` (default today). */
export function currentWhere(day: Date = today()): Prisma.PersonRoleWhereInput {
  return overlapWhere({ serviceStart: day, serviceEnd: day })
}

/** Assignments whose service overlaps `period`. Missing dates mean open-ended. */
function overlapWhere({ serviceStart, serviceEnd }: ServicePeriod): Prisma.PersonRoleWhereInput {
  return {
    AND: [
      serviceEnd ? { OR: [{ serviceStart: null }, { serviceStart: { lte: serviceEnd } }] } : {},
      serviceStart ? { OR: [{ serviceEnd: null }, { serviceEnd: { gte: serviceStart } }] } : {},
    ],
  }
}

function isCurrent({ serviceStart, serviceEnd }: ServicePeriod): boolean {
  const now = today().getTime()
  return (
    (serviceStart === null || serviceStart.getTime() <= now) &&
    (serviceEnd === null || serviceEnd.getTime() >= now)
  )
}

function checkMaxHolders(maxHolders: number | null | undefined): void {
  if (maxHolders != null && maxHolders < 1) throw badUserInput('maxHolders must be at least 1.')
}

/** The rules every assignment must follow; `id` is the assignment being updated, if any. */
async function checkAssignment(
  tx: Prisma.TransactionClient,
  role: RoleModel,
  personId: string,
  period: ServicePeriod,
  id?: string,
): Promise<void> {
  const { serviceStart, serviceEnd } = period
  if (serviceStart && serviceEnd && serviceEnd < serviceStart) {
    throw badUserInput('serviceEnd cannot be before serviceStart.')
  }
  if (role.isBoard && (await tx.unitOwner.count({ where: { personId } })) === 0) {
    throw badUserInput(`${role.name} is a board role: the person must own a unit.`)
  }
  const overlapping = { roleId: role.id, id: id ? { not: id } : undefined, ...overlapWhere(period) }
  if ((await tx.personRole.count({ where: { ...overlapping, personId } })) > 0) {
    throw conflict(`This person already serves as ${role.name} during that period.`)
  }
  if (
    role.maxHolders !== null &&
    (await tx.personRole.count({ where: overlapping })) >= role.maxHolders
  ) {
    throw conflict(
      `${role.name} allows ${String(role.maxHolders)} holder(s) at a time, and that period is taken.`,
    )
  }
}

export const roleOf = (assignment: { roleId: string }, prisma: PrismaClient) =>
  prisma.role.findUniqueOrThrow({ where: { id: assignment.roleId } })

/** Numbers of the units a person owns, sorted. Prisma batches these lookups across a list. */
export async function ownedUnitNumbers(personId: string, prisma: PrismaClient): Promise<string[]> {
  const ownerships = await prisma.person
    .findUnique({ where: { id: personId } })
    .ownerships({ select: { unit: { select: { number: true } } } })
  return (ownerships ?? []).map((ownership) => ownership.unit.number).sort()
}

export const roleQueries: QueryResolvers = {
  roles: (_parent, _args, { prisma }) =>
    prisma.role.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
  role: (_parent, { code }, { prisma }) => prisma.role.findUnique({ where: { code } }),
}

export const roleMutations: MutationResolvers = {
  createRole: (_parent, { input }, { prisma }) => {
    checkMaxHolders(input.maxHolders)
    return prisma.role.create({
      data: {
        ...input,
        isBoard: input.isBoard ?? undefined,
        sortOrder: input.sortOrder ?? undefined,
      },
    })
  },
  updateRole: (_parent, { id, input }, { prisma }) => {
    checkMaxHolders(input.maxHolders)
    return prisma.role.update({
      where: { id },
      data: {
        code: notNull(input.code, 'code'),
        name: notNull(input.name, 'name'),
        description: notNull(input.description, 'description'),
        isBoard: notNull(input.isBoard, 'isBoard'),
        maxHolders: input.maxHolders,
        sortOrder: notNull(input.sortOrder, 'sortOrder'),
      },
    })
  },
  deleteRole: async (_parent, { id }, { prisma }) => {
    if ((await prisma.personRole.count({ where: { roleId: id } })) > 0) {
      throw conflict('This role is assigned to people. Remove those assignments first.')
    }
    return prisma.role.delete({ where: { id } })
  },

  assignRole: (_parent, { input }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const role = await tx.role.findUnique({ where: { code: input.roleCode } })
      if (!role) throw badUserInput(`No role with code "${input.roleCode}".`)
      const person = await tx.person.findUnique({
        where: { id: input.personId },
        select: { id: true },
      })
      if (!person) throw badUserInput(`No person with id ${input.personId}.`)
      const period = {
        serviceStart: input.serviceStart ?? null,
        serviceEnd: input.serviceEnd ?? null,
      }
      await checkAssignment(tx, role, input.personId, period)
      return tx.personRole.create({
        data: { personId: input.personId, roleId: role.id, ...period },
      })
    }),
  updateRoleAssignment: (_parent, { id, input }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const current = await tx.personRole.findUniqueOrThrow({
        where: { id },
        include: { role: true },
      })
      const period = {
        serviceStart: input.serviceStart === undefined ? current.serviceStart : input.serviceStart,
        serviceEnd: input.serviceEnd === undefined ? current.serviceEnd : input.serviceEnd,
      }
      await checkAssignment(tx, current.role, current.personId, period, id)
      return tx.personRole.update({ where: { id }, data: period })
    }),
  removeRoleAssignment: (_parent, { id }, { prisma }) =>
    prisma.personRole.delete({ where: { id } }),
}

export const Role: RoleResolvers = {
  holders: async (role, { current }, { prisma }) =>
    (await prisma.role.findUnique({ where: { id: role.id } }).assignments({
      where: current ? currentWhere() : {},
      orderBy: [{ person: { name: 'asc' } }, { serviceStart: 'asc' }],
    })) ?? [],
}

export const RoleAssignment: RoleAssignmentResolvers = {
  ...personFields,
  unitNumbers: (assignment, _args, { prisma }) => ownedUnitNumbers(assignment.personId, prisma),
  role: (assignment, _args, { prisma }) => roleOf(assignment, prisma),
  roleCode: async (assignment, _args, { prisma }) => (await roleOf(assignment, prisma)).code,
  roleName: async (assignment, _args, { prisma }) => (await roleOf(assignment, prisma)).name,
  isBoard: async (assignment, _args, { prisma }) => (await roleOf(assignment, prisma)).isBoard,
  isCurrent: (assignment) => isCurrent(assignment),
}

/** Person fields that come from roles and ownership; merged into the Person resolvers. */
export const personRoleFields = {
  isMember: async (person: { id: string }, _args: unknown, { prisma }: GraphQLContext) =>
    (
      (await prisma.person
        .findUnique({ where: { id: person.id } })
        .ownerships({ select: { id: true }, take: 1 })) ?? []
    ).length > 0,
  roles: async (
    person: { id: string },
    { current }: { current?: boolean | null },
    { prisma }: GraphQLContext,
  ) =>
    (await prisma.person.findUnique({ where: { id: person.id } }).roles({
      where: current ? currentWhere() : {},
      orderBy: [{ role: { sortOrder: 'asc' } }, { serviceStart: 'asc' }],
    })) ?? [],
}
