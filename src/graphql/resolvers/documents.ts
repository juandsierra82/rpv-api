import type { MutationResolvers, QueryResolvers } from '../generated/resolvers-types.ts'
import type { Document } from '../../generated/prisma/client.ts'
import { notNull } from '../errors.ts'

const documentOrder = [{ folder: 'asc' }, { sortOrder: 'asc' }, { title: 'asc' }] as const

export const documentQueries: QueryResolvers = {
  documents: (_parent, { folder }, { prisma }) =>
    prisma.document.findMany({
      where: folder == null ? {} : { folder },
      orderBy: [...documentOrder],
    }),
  document: (_parent, { id }, { prisma }) => prisma.document.findUnique({ where: { id } }),
  // Folders come out in alphabetical order; documents keep their sortOrder within each folder.
  documentFolders: async (_parent, _args, { prisma }) => {
    const documents = await prisma.document.findMany({ orderBy: [...documentOrder] })
    const folders = new Map<string, Document[]>()
    for (const document of documents) {
      const list = folders.get(document.folder)
      if (list) list.push(document)
      else folders.set(document.folder, [document])
    }
    return [...folders].map(([name, items]) => ({ name, documents: items }))
  },
}

export const documentMutations: MutationResolvers = {
  createDocument: (_parent, { input }, { prisma }) =>
    prisma.document.create({
      data: { ...input, sortOrder: input.sortOrder ?? undefined },
    }),
  updateDocument: (_parent, { id, input }, { prisma }) =>
    prisma.document.update({
      where: { id },
      data: {
        folder: notNull(input.folder, 'folder'),
        kind: notNull(input.kind, 'kind'),
        title: notNull(input.title, 'title'),
        description: input.description,
        url: notNull(input.url, 'url'),
        sortOrder: notNull(input.sortOrder, 'sortOrder'),
      },
    }),
  deleteDocument: (_parent, { id }, { prisma }) => prisma.document.delete({ where: { id } }),
}
