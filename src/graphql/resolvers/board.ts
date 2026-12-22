import type { BoardMemberResolvers, QueryResolvers } from '../generated/resolvers-types.ts'
import { activePerson, ownedUnitNumbers } from './personFields.ts'
import {
  currentCommittee,
  dayWithin,
  memberList,
  notEndedBy,
  seatFields,
  servingOn,
} from './committees.ts'

export const boardQueries: QueryResolvers = {
  // The current BOARD committee (latest started, else the next one). Without asOf: its seats that
  // haven't ended, started or not. With asOf: the seats serving on that day.
  board: async (_parent, { asOf }, { prisma }) => {
    const committee = await currentCommittee(prisma, 'BOARD', asOf ?? undefined)
    if (!committee) return []
    return prisma.committeeMember.findMany({
      where: {
        committeeId: committee.id,
        ...(asOf ? servingOn(dayWithin(committee, asOf)) : notEndedBy(dayWithin(committee))),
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
