import type { BoardMemberResolvers, QueryResolvers } from '../generated/resolvers-types.ts'
import { activePerson, ownedUnitNumbers } from './personFields.ts'
import { currentCommittee, dayWithin, memberList, seatFields, servingOn } from './committees.ts'

export const boardQueries: QueryResolvers = {
  // The current BOARD committee (latest started, else the next one), and its seats on that day.
  board: async (_parent, { asOf }, { prisma }) => {
    const committee = await currentCommittee(prisma, 'BOARD', asOf ?? undefined)
    if (!committee) return []
    return prisma.committeeMember.findMany({
      where: {
        committeeId: committee.id,
        ...servingOn(dayWithin(committee, asOf ?? undefined)),
        ...activePerson,
      },
      ...memberList,
    })
  },
  boardMember: (_parent, { id }, { prisma }) =>
    prisma.committeeMember.findFirst({
      where: { id, committee: { type: 'BOARD' }, ...activePerson },
      include: memberList.include,
    }),
}

export const BoardMember: BoardMemberResolvers = {
  ...seatFields,
  unit: async (member, _args, { prisma }) =>
    (await ownedUnitNumbers(member.personId, prisma)).join(', '),
  serviceStart: (member) => member.startDate,
  serviceEnd: (member) => member.endDate,
}
