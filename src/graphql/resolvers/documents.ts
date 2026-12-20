import type { DocumentResourceType, Prisma, PrismaClient } from '../../generated/prisma/client.ts'
import { documentOrder } from '../documentsByResource.ts'
import { badUserInput, conflict, forbidden, notNull } from '../errors.ts'
import type {
  DocumentResolvers,
  MutationResolvers,
  QueryResolvers,
} from '../generated/resolvers-types.ts'

const SLUG_PATH = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/

function checkPath(path: string): string {
  if (!SLUG_PATH.test(path)) {
    throw badUserInput(
      `"${path}" is not a valid path. Use lowercase slugs joined by "/", e.g. "bylaws/amendments".`,
    )
  }
  return path
}

function folderName(path: string): string {
  const segment = path.slice(path.lastIndexOf('/') + 1)
  return segment
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/** Generic documents, optionally limited to a path and the paths below it. */
function genericDocuments(path: string | null | undefined): Prisma.DocumentWhereInput {
  if (path == null) return { resourceType: null }
  checkPath(path)
  // '0' is the character right after '/', so this range is every path starting with `${path}/`
  // and can use the plain btree index (LIKE 'path/%' can't with this collation).
  return {
    resourceType: null,
    OR: [{ namespacePrefix: path }, { namespacePrefix: { gte: `${path}/`, lt: `${path}0` } }],
  }
}

async function checkResource(
  prisma: PrismaClient,
  resourceType: DocumentResourceType | null,
  resourceId: string | null,
): Promise<void> {
  if ((resourceType === null) !== (resourceId === null)) {
    throw badUserInput('Give both resourceType and resourceId, or neither.')
  }
  if (resourceType === null || resourceId === null) return
  const where = { where: { id: resourceId }, select: { id: true } }
  const exists =
    resourceType === 'UNIT'
      ? await prisma.unit.findUnique(where)
      : await prisma.person.findUnique(where)
  if (!exists) throw badUserInput(`No ${resourceType.toLowerCase()} with id ${resourceId}.`)
}

export async function assertNoDocuments(
  prisma: PrismaClient,
  resourceType: DocumentResourceType,
  resourceId: string,
): Promise<void> {
  if ((await prisma.document.count({ where: { resourceType, resourceId } })) > 0) {
    throw conflict(
      `This ${resourceType.toLowerCase()} has documents. Delete them or move them first.`,
    )
  }
}

export const documentQueries: QueryResolvers = {
  documents: (_parent, { namespacePrefix }, { prisma }) =>
    prisma.document.findMany({
      where: genericDocuments(namespacePrefix),
      orderBy: [...documentOrder],
    }),
  document: async (_parent, { id }, { prisma, access }) => {
    const document = await prisma.document.findUnique({ where: { id } })
    if (document?.resourceId) {
      const allowed =
        document.resourceType === 'UNIT'
          ? await access.canReadUnit(document.resourceId)
          : access.canReadPerson(document.resourceId)
      if (!allowed) throw forbidden('You can only see documents of your own unit or yourself.')
    }
    return document
  },
  documentFolders: async (_parent, { namespacePrefix }, { prisma }) => {
    const documents = await prisma.document.findMany({
      where: genericDocuments(namespacePrefix),
      orderBy: [...documentOrder],
    })
    const folders = Map.groupBy(documents, (document) => document.namespacePrefix)
    return [...folders].map(([path, items]) => ({
      path,
      name: folderName(path),
      documents: items,
    }))
  },
}

export const documentMutations: MutationResolvers = {
  createDocument: async (_parent, { input: { sections, ...input } }, { prisma }) => {
    checkPath(input.namespacePrefix)
    await checkResource(prisma, input.resourceType ?? null, input.resourceId ?? null)
    return prisma.document.create({
      data: {
        ...input,
        sortOrder: input.sortOrder ?? undefined,
        sections: sections
          ? {
              create: sections.map((section, index) => ({
                ...section,
                sortOrder: section.sortOrder ?? index + 1,
              })),
            }
          : undefined,
      },
    })
  },
  updateDocument: async (_parent, { id, input }, { prisma }) => {
    if (input.namespacePrefix != null) checkPath(input.namespacePrefix)
    if (input.resourceType !== undefined || input.resourceId !== undefined) {
      const current = await prisma.document.findUniqueOrThrow({
        where: { id },
        select: { resourceType: true, resourceId: true },
      })
      await checkResource(
        prisma,
        input.resourceType === undefined ? current.resourceType : input.resourceType,
        input.resourceId === undefined ? current.resourceId : input.resourceId,
      )
    }
    return prisma.document.update({
      where: { id },
      data: {
        namespacePrefix: notNull(input.namespacePrefix, 'namespacePrefix'),
        kind: notNull(input.kind, 'kind'),
        title: notNull(input.title, 'title'),
        description: input.description,
        url: notNull(input.url, 'url'),
        sortOrder: notNull(input.sortOrder, 'sortOrder'),
        resourceType: input.resourceType,
        resourceId: input.resourceId,
      },
    })
  },
  deleteDocument: (_parent, { id }, { prisma }) => prisma.document.delete({ where: { id } }),

  addDocumentSection: (_parent, { input }, { prisma }) =>
    prisma.documentSection.create({
      data: { ...input, sortOrder: input.sortOrder ?? undefined },
    }),
  updateDocumentSection: (_parent, { id, input }, { prisma }) =>
    prisma.documentSection.update({
      where: { id },
      data: {
        label: notNull(input.label, 'label'),
        title: notNull(input.title, 'title'),
        url: notNull(input.url, 'url'),
        sortOrder: notNull(input.sortOrder, 'sortOrder'),
      },
    }),
  removeDocumentSection: (_parent, { id }, { prisma }) =>
    prisma.documentSection.delete({ where: { id } }),
}

const storedFile = (url: string) => url.startsWith('/files/')

export const Document: DocumentResolvers = {
  folderName: (document) => folderName(document.namespacePrefix),
  url: (document, _args, { apiUrl }) =>
    document.url.startsWith('/') ? new URL(document.url, apiUrl).href : document.url,
  requiresSignIn: (document) => storedFile(document.url),
  sections: async (document, _args, { prisma }) =>
    (await prisma.document
      .findUnique({ where: { id: document.id } })
      .sections({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] })) ?? [],
  unit: (document, _args, { prisma }) =>
    document.resourceType === 'UNIT' && document.resourceId
      ? prisma.unit.findUnique({ where: { id: document.resourceId } })
      : null,
  person: (document, _args, { prisma }) =>
    document.resourceType === 'PERSON' && document.resourceId
      ? prisma.person.findUnique({ where: { id: document.resourceId } })
      : null,
}
