import type {
  Committee as CommitteeModel,
  CommitteeType,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.ts'
import type { GraphQLContext } from '../context.ts'
import { badUserInput, conflict, notNull } from '../errors.ts'
import type {
  CommitteeMemberResolvers,
  CommitteeResolvers,
  MutationResolvers,
  QueryResolvers,
} from '../generated/resolvers-types.ts'
import type { CommitteeMemberParent } from '../models.ts'
import { assertNoDocuments, withStatus } from './documents.ts'
import { ownedUnitNumbers, personFields, personStatusWhere } from './personFields.ts'

type Db = PrismaClient | Prisma.TransactionClient

/** Today's date at UTC midnight, the way @db.Date values come back from Prisma. */
export function today(): Date {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

/**
 * The current committee of a type: the latest started on or before `day`, else the next upcoming one.
 * Two small indexed queries at most (type, start_date).
 */
export async function currentCommittee(
  db: Db,
  type: CommitteeType,
  day: Date = today(),
  buildingId?: string,
): Promise<CommitteeModel | null> {
  const where = { type, buildingId }
  return (
    (await db.committee.findFirst({
      where: { ...where, startDate: { lte: day } },
      orderBy: { startDate: 'desc' },
    })) ??
    (await db.committee.findFirst({
      where: { ...where, startDate: { gt: day } },
      orderBy: { startDate: 'asc' },
    }))
  )
}

/**
 * The day a committee's "current" members are read on: `day`, moved into the committee's period,
 * so an upcoming committee shows its starting members and an ended one its last members.
 */
export function dayWithin(committee: CommitteeModel, day: Date = today()): Date {
  if (day < committee.startDate) return committee.startDate
  if (committee.endDate && day > committee.endDate) return committee.endDate
  return day
}

/**
 * Seats that overlap `start`..`end` (null end means open-ended). A seat's missing dates mean the
 * committee's own, and seats always lie within the committee's period, so null compares as open.
 */
function overlapping(start: Date, end: Date | null): Prisma.CommitteeMemberWhereInput {
  return {
    AND: [
      end ? { OR: [{ startDate: null }, { startDate: { lte: end } }] } : {},
      { OR: [{ endDate: null }, { endDate: { gte: start } }] },
    ],
  }
}

/** Seats serving on `day`. */
export const servingOn = (day: Date) => overlapping(day, day)

/**
 * "Current" seats: not ended by `day`, whether or not they've started. A seat's missing end date
 * means the committee's own. Read on dayWithin(committee): an upcoming committee shows all its
 * seats, an ended one its last members.
 */
export const notEndedBy = (day: Date): Prisma.CommitteeMemberWhereInput => ({
  OR: [{ endDate: null }, { endDate: { gte: day } }],
})

/** Seats of active people, in display order, with the person and role loaded in the same query. */
export const memberList = {
  include: { person: true, role: true },
  orderBy: [{ role: { sortOrder: 'asc' } }, { person: { name: 'asc' } }],
} as const satisfies Prisma.CommitteeMemberFindManyArgs

/** True when `day` is within the committee's period. */
export const isActiveOn = (committee: CommitteeModel, day = today()) =>
  committee.startDate <= day && (committee.endDate === null || committee.endDate >= day)

function isServing(member: CommitteeMemberParent, committee: CommitteeModel, day = today()) {
  const start = member.startDate ?? committee.startDate
  const end = member.endDate ?? committee.endDate
  return start <= day && (end === null || end >= day)
}

const committeeOf = (member: { committeeId: string }, db: Db) =>
  db.committee.findUniqueOrThrow({ where: { id: member.committeeId } })

const roleOf = (member: CommitteeMemberParent, db: Db) =>
  member.role
    ? Promise.resolve(member.role)
    : db.role.findUniqueOrThrow({ where: { id: member.roleId } })

interface SeatInput {
  committeeId: string
  personId: string
  roleCode: string
  startDate: Date | null
  endDate: Date | null
}

/**
 * Checks every rule for a seat and returns the role's id. Runs inside the transaction that writes
 * the seat, with the committee row locked, so two admins can't both take the last place.
 * `id` is the seat being updated, if any.
 */
async function checkSeat(tx: Prisma.TransactionClient, seat: SeatInput, id?: string) {
  await tx.$queryRaw`SELECT id FROM committees WHERE id = ${seat.committeeId}::uuid FOR UPDATE`
  const committee = await tx.committee.findUnique({ where: { id: seat.committeeId } })
  if (!committee) throw badUserInput('There is no committee with this id.')
  const role = await tx.role.findUnique({ where: { code: seat.roleCode } })
  if (!role) throw badUserInput(`No role with code "${seat.roleCode}".`)
  if (role.committeeType !== committee.type) {
    throw badUserInput(`${role.name} is a ${role.committeeType} role, not a ${committee.type} one.`)
  }
  const person = await tx.person.findUnique({
    where: { id: seat.personId },
    select: { archivedAt: true },
  })
  if (!person) throw badUserInput('There is no person with this id.')
  if (person.archivedAt) throw badUserInput('This person is archived. Unarchive them first.')
  if (
    committee.type === 'BOARD' &&
    (await tx.unitOwner.count({ where: { personId: seat.personId } })) === 0
  ) {
    throw badUserInput('Board members must own a unit.')
  }

  const start = seat.startDate ?? committee.startDate
  const end = seat.endDate ?? committee.endDate
  if (start < committee.startDate || (committee.endDate && end && end > committee.endDate)) {
    throw badUserInput("The dates must be within the committee's period.")
  }
  if (end && end < start) throw badUserInput('endDate cannot be before startDate.')

  const others: Prisma.CommitteeMemberWhereInput = {
    committeeId: committee.id,
    id: id ? { not: id } : undefined,
    ...overlapping(start, end),
  }
  if ((await tx.committeeMember.count({ where: { ...others, personId: seat.personId } })) > 0) {
    throw conflict('This person already has a seat on this committee during those dates.')
  }
  if (
    role.maxHolders !== null &&
    (await tx.committeeMember.count({ where: { ...others, roleId: role.id } })) >= role.maxHolders
  ) {
    throw conflict(
      `${role.name} allows ${String(role.maxHolders)} holder(s) at a time, and those dates are taken.`,
    )
  }
  if (
    committee.maxMembers !== null &&
    (await tx.committeeMember.count({ where: { ...others, person: { archivedAt: null } } })) >=
      committee.maxMembers
  ) {
    throw conflict(
      `This committee allows ${String(committee.maxMembers)} members at a time, and those dates are full.`,
    )
  }
  return role.id
}

function checkMaxMembers(maxMembers: number | null | undefined) {
  if (maxMembers != null && maxMembers < 1) throw badUserInput('maxMembers must be at least 1.')
}

export const committeeQueries: QueryResolvers = {
  committeeById: (_parent, { id }, { prisma }) => prisma.committee.findUnique({ where: { id } }),
}

export const committeeMutations: MutationResolvers = {
  createCommittee: async (_parent, { input }, { prisma }) => {
    checkMaxMembers(input.maxMembers)
    if (input.endDate && input.endDate < input.startDate) {
      throw badUserInput('endDate cannot be before startDate.')
    }
    const building = await prisma.building.findUnique({ where: { id: input.buildingId } })
    if (!building) throw badUserInput('There is no building with this id.')
    return prisma.committee.create({ data: input })
  },
  updateCommittee: (_parent, { id, input }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      checkMaxMembers(input.maxMembers)
      const current = await tx.committee.findUnique({ where: { id } })
      if (!current) throw badUserInput('There is no committee with this id.')
      const startDate = notNull(input.startDate, 'startDate') ?? current.startDate
      const endDate = input.endDate === undefined ? current.endDate : input.endDate
      if (endDate && endDate < startDate) throw badUserInput('endDate cannot be before startDate.')
      // Seats must stay within the period.
      const outside = await tx.committeeMember.count({
        where: {
          committeeId: id,
          OR: [
            { startDate: { lt: startDate } },
            // A seat that ends before the new start would be left with no days.
            { endDate: { lt: startDate } },
            ...(endDate ? [{ endDate: { gt: endDate } }, { startDate: { gt: endDate } }] : []),
          ],
        },
      })
      if (outside > 0) {
        throw badUserInput(
          "Some members' dates would fall outside the new period. Change them first.",
        )
      }
      return tx.committee.update({
        where: { id },
        data: {
          name: notNull(input.name, 'name'),
          description: notNull(input.description, 'description'),
          startDate,
          endDate,
          maxMembers: input.maxMembers,
        },
      })
    }),
  deleteCommittee: async (_parent, { id }, { prisma }) => {
    if ((await prisma.committeeMember.count({ where: { committeeId: id } })) > 0) {
      throw conflict('This committee has members. Remove them first.')
    }
    await assertNoDocuments(prisma, 'COMMITTEE', id)
    return prisma.committee.delete({ where: { id } })
  },

  addCommitteeMember: (_parent, { input }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const seat = {
        ...input,
        startDate: input.startDate ?? null,
        endDate: input.endDate ?? null,
      }
      const roleId = await checkSeat(tx, seat)
      return tx.committeeMember.create({
        data: {
          committeeId: seat.committeeId,
          personId: seat.personId,
          roleId,
          startDate: seat.startDate,
          endDate: seat.endDate,
        },
      })
    }),
  updateCommitteeMember: (_parent, { id, input }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const current = await tx.committeeMember.findUnique({
        where: { id },
        include: { role: true },
      })
      if (!current) throw badUserInput('There is no committee member with this id.')
      const seat = {
        committeeId: current.committeeId,
        personId: current.personId,
        roleCode: notNull(input.roleCode, 'roleCode') ?? current.role.code,
        startDate: input.startDate === undefined ? current.startDate : input.startDate,
        endDate: input.endDate === undefined ? current.endDate : input.endDate,
      }
      const roleId = await checkSeat(tx, seat, id)
      return tx.committeeMember.update({
        where: { id },
        data: { roleId, startDate: seat.startDate, endDate: seat.endDate },
      })
    }),
  removeCommitteeMember: (_parent, { id }, { prisma }) =>
    prisma.committeeMember.delete({ where: { id } }),
}

export const Committee: CommitteeResolvers = {
  isActive: (committee) => isActiveOn(committee),
  building: (committee, _args, { prisma }) =>
    prisma.building.findUniqueOrThrow({ where: { id: committee.buildingId } }),
  members: async (committee, { current, filterByStatus }, { prisma }) =>
    (await prisma.committee.findUnique({ where: { id: committee.id } }).members({
      where: {
        ...(current ? notEndedBy(dayWithin(committee)) : {}),
        person: personStatusWhere(filterByStatus),
      },
      ...memberList,
    })) ?? [],
  documents: async (committee, { type, filterByStatus }, { documentsByResource }) =>
    withStatus(await documentsByResource('COMMITTEE', committee.id), filterByStatus, type),
}

/** Fields shared by CommitteeMember and BoardMember: the person's and role's details on the seat. */
export const seatFields = {
  ...personFields,
  unitNumbers: (member: CommitteeMemberParent, _args: unknown, { prisma }: GraphQLContext) =>
    ownedUnitNumbers(member.personId, prisma),
  roleCode: async (member: CommitteeMemberParent, _args: unknown, { prisma }: GraphQLContext) =>
    (await roleOf(member, prisma)).code,
  title: async (member: CommitteeMemberParent, _args: unknown, { prisma }: GraphQLContext) =>
    (await roleOf(member, prisma)).name,
}

export const CommitteeMember: CommitteeMemberResolvers = {
  ...seatFields,
  role: (member, _args, { prisma }) => roleOf(member, prisma),
  committee: (member, _args, { prisma }) => committeeOf(member, prisma),
  isCurrent: async (member, _args, { prisma }) =>
    isServing(member, await committeeOf(member, prisma)),
}

/** Person fields that come from committees and ownership; merged into the Person resolvers. */
export const personCommitteeFields = {
  isMember: async (
    person: { id: string; archivedAt?: Date | null },
    _args: unknown,
    { prisma }: GraphQLContext,
  ) =>
    !person.archivedAt &&
    (
      (await prisma.person
        .findUnique({ where: { id: person.id } })
        .ownerships({ select: { id: true }, take: 1 })) ?? []
    ).length > 0,
  committeeMemberships: async (
    person: { id: string },
    { current }: { current?: boolean | null },
    { prisma }: GraphQLContext,
  ) => {
    const day = today()
    const seats =
      (await prisma.person.findUnique({ where: { id: person.id } }).committeeMemberships({
        // Current: seats that haven't ended, on a committee that hasn't ended. Seats that start
        // later (an upcoming committee or a later term) count as current too.
        where: current
          ? {
              ...notEndedBy(day),
              committee: { OR: [{ endDate: null }, { endDate: { gte: day } }] },
            }
          : {},
        include: { role: true, committee: true },
        orderBy: [{ committee: { type: 'asc' } }, { role: { sortOrder: 'asc' } }],
      })) ?? []
    if (!current || seats.length === 0) return seats
    // Only the current committee of each type (latest started, else the next one), as for board.
    const currentIds = new Map<string, Promise<string | undefined>>()
    const isCurrent = await Promise.all(
      seats.map(async ({ committee }) => {
        const key = `${committee.buildingId}:${committee.type}`
        if (!currentIds.has(key)) {
          currentIds.set(
            key,
            currentCommittee(prisma, committee.type, day, committee.buildingId).then(
              (found) => found?.id,
            ),
          )
        }
        return (await currentIds.get(key)) === committee.id
      }),
    )
    return seats.filter((_seat, index) => isCurrent[index])
  },
}
