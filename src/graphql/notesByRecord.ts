import type { NotableType, Prisma, PrismaClient } from '../generated/prisma/client.ts'
import { createBatchLoader } from './batchLoader.ts'
import type { NoteParent } from './models.ts'

export type NotesByRecord = (type: NotableType, id: string) => Promise<NoteParent[]>

export const noteInclude = { user: true } as const satisfies Prisma.NoteInclude

/** Newest first. Notes point to their record without a Prisma relation, so Prisma can't batch these. */
export function createNotesByRecord(prisma: PrismaClient): NotesByRecord {
  const loaderFor = (notableType: NotableType) =>
    createBatchLoader(
      (ids) =>
        prisma.note.findMany({
          where: { notableType, notableId: { in: ids } },
          include: noteInclude,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        }),
      (note) => note.notableId,
    )
  const loaders = { PROJECT: loaderFor('PROJECT') }
  return (type, id) => loaders[type](id)
}
