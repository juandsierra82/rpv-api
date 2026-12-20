import type { BoardMemberResolvers, QueryResolvers } from '../generated/resolvers-types.ts'
import { ownedUnitNumbers, personFields } from './personFields.ts'
import { currentWhere, roleOf } from './roles.ts'

const boardOrder = [{ role: { sortOrder: 'asc' as const } }, { person: { name: 'asc' as const } }]

export const boardQueries: QueryResolvers = {
  board: (_parent, { asOf }, { prisma }) =>
    prisma.personRole.findMany({
      where: { ...currentWhere(asOf ?? undefined), role: { isBoard: true } },
      orderBy: boardOrder,
    }),
  boardMember: (_parent, { id }, { prisma }) =>
    prisma.personRole.findFirst({ where: { id, role: { isBoard: true } } }),
}

export const BoardMember: BoardMemberResolvers = {
  ...personFields,
  title: async (member, _args, { prisma }) => (await roleOf(member, prisma)).name,
  roleCode: async (member, _args, { prisma }) => (await roleOf(member, prisma)).code,
  unit: async (member, _args, { prisma }) =>
    (await ownedUnitNumbers(member.personId, prisma)).join(', '),
  unitNumbers: (member, _args, { prisma }) => ownedUnitNumbers(member.personId, prisma),
}
