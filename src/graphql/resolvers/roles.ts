import { badUserInput, conflict, notNull } from '../errors.ts'
import type { MutationResolvers, QueryResolvers } from '../generated/resolvers-types.ts'

/** Role codes: uppercase letters, digits and _, starting with a letter (also a check constraint). */
const ROLE_CODE = /^[A-Z][A-Z0-9_]*$/

function checkCode(code: string | null | undefined): void {
  if (code != null && !ROLE_CODE.test(code)) {
    throw badUserInput(
      `"${code}" is not a valid role code. Use uppercase letters, digits and _, e.g. "BOARD_SECRETARY".`,
    )
  }
}

function checkMaxHolders(maxHolders: number | null | undefined): void {
  if (maxHolders != null && maxHolders < 1) throw badUserInput('maxHolders must be at least 1.')
}

export const roleQueries: QueryResolvers = {
  roles: (_parent, _args, { prisma }) =>
    prisma.role.findMany({
      orderBy: [{ committeeType: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    }),
  role: (_parent, { code }, { prisma }) => prisma.role.findUnique({ where: { code } }),
}

export const roleMutations: MutationResolvers = {
  createRole: (_parent, { input }, { prisma }) => {
    checkCode(input.code)
    checkMaxHolders(input.maxHolders)
    return prisma.role.create({ data: { ...input, sortOrder: input.sortOrder ?? undefined } })
  },
  updateRole: async (_parent, { id, input }, { prisma }) => {
    checkCode(input.code)
    checkMaxHolders(input.maxHolders)
    if (
      input.committeeType != null &&
      (await prisma.committeeMember.count({ where: { roleId: id } })) > 0
    ) {
      throw conflict("People hold this role, so its committee type can't change.")
    }
    return prisma.role.update({
      where: { id },
      data: {
        code: notNull(input.code, 'code'),
        name: notNull(input.name, 'name'),
        description: notNull(input.description, 'description'),
        committeeType: notNull(input.committeeType, 'committeeType'),
        maxHolders: input.maxHolders,
        sortOrder: notNull(input.sortOrder, 'sortOrder'),
      },
    })
  },
  deleteRole: async (_parent, { id }, { prisma }) => {
    if ((await prisma.committeeMember.count({ where: { roleId: id } })) > 0) {
      throw conflict('People hold this role, including past terms. Remove those seats first.')
    }
    return prisma.role.delete({ where: { id } })
  },
}
