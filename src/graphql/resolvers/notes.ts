import { badUserInput, forbidden } from '../errors.ts'
import type { MutationResolvers, NoteResolvers } from '../generated/resolvers-types.ts'
import { requiredText } from '../inputChecks.ts'
import { noteInclude } from '../notesByRecord.ts'

export const noteMutations: MutationResolvers = {
  addNote: async (_parent, { input }, { prisma, currentUser }) => {
    if (!currentUser) throw forbidden()
    const body = requiredText(input.body, 'body')
    const exists = await {
      PROJECT: () => prisma.project.count({ where: { id: input.notableId } }),
    }[input.notableType]()
    if (!exists) {
      throw badUserInput(`There is no ${input.notableType.toLowerCase()} with this id.`)
    }
    return prisma.note.create({
      data: { ...input, body, userId: currentUser.id },
      include: noteInclude,
    })
  },
  updateNote: (_parent, { id, body }, { prisma }) =>
    prisma.note.update({
      where: { id },
      data: { body: requiredText(body, 'body') },
      include: noteInclude,
    }),
  deleteNote: (_parent, { id }, { prisma }) =>
    prisma.note.delete({ where: { id }, include: noteInclude }),
}

export const Note: NoteResolvers = {
  project: ({ notableId }, _args, { prisma }) =>
    prisma.project.findUnique({ where: { id: notableId } }),
}
