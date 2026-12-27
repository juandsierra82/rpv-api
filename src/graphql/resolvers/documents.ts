import { randomUUID } from 'node:crypto'
import type {
  Document as DocumentModel,
  DocumentResourceType,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.ts'
import type { Access } from '../access.ts'
import { documentOrder, readableTypes } from '../documentsByResource.ts'
import { badUserInput, conflict, forbidden, notFound, notNull } from '../errors.ts'
import type { FileStorage } from '../../fileStore.ts'
import type {
  DocumentResolvers,
  DocumentStatus,
  MutationResolvers,
  QueryResolvers,
} from '../generated/resolvers-types.ts'
import { fileUrl } from '../fileUrl.ts'
import {
  assertUploaded,
  createStoredUpload,
  isStoredFile,
  requireStorage,
} from '../storedUploads.ts'
import { transactionInclude } from '../transactionsByTransactee.ts'
import { hasTags, tagList, toTags } from './tags.ts'

/**
 * Deleted documents (`deletedAt` set) are kept with their files, but the API treats them as gone:
 * every query leaves them out and every mutation answers NOT_FOUND, like a record that never existed.
 * Clients can't tell the difference. Archived documents are only hidden from lists by default.
 */
export const notDeleted = { deletedAt: null } as const

export function documentStatusWhere(
  status: DocumentStatus | null | undefined,
): Prisma.DocumentWhereInput {
  switch (status ?? 'ACTIVE') {
    case 'ACTIVE':
      return { archivedAt: null }
    case 'ARCHIVED':
      return { archivedAt: { not: null } }
    case 'ALL':
      return {}
  }
}

/** The same status filter for documents already loaded (the per-request batch loader). */
export function withStatus<T extends Pick<DocumentModel, 'archivedAt' | 'type'>>(
  documents: T[],
  status: DocumentStatus | null | undefined,
  type?: DocumentModel['type'] | null,
): T[] {
  const wanted = status ?? 'ACTIVE'
  return documents.filter(
    (document) =>
      (wanted === 'ALL' || (wanted === 'ARCHIVED') === Boolean(document.archivedAt)) &&
      (!type || document.type === type),
  )
}

/** A document that hasn't been deleted, or NOT_FOUND. */
async function liveDocument(prisma: PrismaClient, id: string): Promise<DocumentModel> {
  const document = await prisma.document.findFirst({ where: { id, ...notDeleted } })
  if (!document) throw notFound()
  return document
}

/** Uploaded document files: /files/documents/<uuid>/<file name>. */
const DOCUMENT_FILE =
  /^\/files\/documents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9._-]+$/
export const DOCUMENT_MAX_BYTES = 25 * 1024 * 1024
const DOCUMENT_UPLOAD_SECONDS = 15 * 60
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/

/** A URL-safe file name that keeps the original's look: "2027-01 Minutes (final).pdf" → "2027-01-Minutes-final.pdf". */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  const cleaned = base
    .normalize('NFKD')
    // Accents become their own characters after NFKD; drop them so "é" stays "e".
    .replace(/\p{M}+/gu, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|-+$/g, '')
    .replace(/-+\./g, '.')
    .slice(-100)
    .replace(/^[-.]+/, '')
  return cleaned || 'file'
}

/**
 * A stored file (`/files/...`) must be an upload from createDocumentUpload that has finished.
 * Outside links are not checked. Files already stored (e.g. the seeded bylaws) stay valid as long as
 * the url doesn't change.
 */
async function checkStoredFile(url: string, fileStorage: FileStorage | null): Promise<void> {
  if (isStoredFile(url)) await checkUploadedFile(url, fileStorage)
}

export async function checkUploadedFile(
  url: string,
  fileStorage: FileStorage | null,
): Promise<void> {
  if (!DOCUMENT_FILE.test(url)) {
    throw badUserInput('A stored file must be the filePath from createDocumentUpload.')
  }
  await assertUploaded(
    requireStorage(fileStorage, 'Document'),
    url,
    'The file has not been uploaded yet. Upload it first, then save.',
  )
}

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
function genericDocuments(
  path: string | null | undefined,
  status: DocumentStatus | null | undefined,
  access: Access,
): Prisma.DocumentWhereInput {
  const where = {
    resourceType: null,
    ...notDeleted,
    ...documentStatusWhere(status),
    ...readableTypes(access),
  }
  if (path == null) return where
  checkPath(path)
  // '0' is the character right after '/', so this range is every path starting with `${path}/`
  // and can use the plain btree index (LIKE 'path/%' can't with this collation).
  return {
    ...where,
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
  const exists = await {
    UNIT: () => prisma.unit.findUnique(where),
    PERSON: () => prisma.person.findUnique(where),
    BUILDING: () => prisma.building.findUnique(where),
    COMMITTEE: () => prisma.committee.findUnique(where),
    PROJECT: () => prisma.project.findUnique(where),
    VENDOR: () => prisma.vendor.findUnique(where),
    TRANSACTION_GROUP: () => prisma.transactionGroup.findUnique(where),
    TRANSACTION: () => prisma.transaction.findUnique(where),
  }[resourceType]()
  if (!exists) throw badUserInput(`No ${resourceName(resourceType)} with id ${resourceId}.`)
}

const resourceName = (type: DocumentResourceType) => type.toLowerCase().replace('_', ' ')

export async function assertNoDocuments(
  prisma: Prisma.TransactionClient,
  resourceType: DocumentResourceType,
  resourceId: string,
): Promise<void> {
  if ((await prisma.document.count({ where: { resourceType, resourceId, ...notDeleted } })) > 0) {
    throw conflict(
      `This ${resourceName(resourceType)} has documents. Delete them or move them first.`,
    )
  }
}

/**
 * Who may read a resource's documents: unit documents need your own unit, person documents
 * yourself, transaction group documents an admin or guest, who read everything, and a transaction's
 * documents whatever its unit or project needs. The others are
 * for any signed-in user, which the auth plugin and /files already require.
 */
export async function canReadResource(
  prisma: PrismaClient,
  access: Access,
  resourceType: DocumentResourceType,
  resourceId: string,
): Promise<boolean> {
  if (resourceType === 'UNIT') return access.canReadUnit(resourceId)
  if (resourceType === 'PERSON') return access.canReadPerson(resourceId)
  if (resourceType === 'TRANSACTION_GROUP') return access.readsEverything
  if (resourceType === 'TRANSACTION') {
    const transaction = await prisma.transaction.findUnique({ where: { id: resourceId } })
    if (!transaction) return false
    return transaction.transacteeType === 'PROJECT' || access.canReadUnit(transaction.transacteeId)
  }
  return true
}

export const documentQueries: QueryResolvers = {
  resourceDocuments: async (
    _parent,
    { resourceType, resourceId, type, filterByStatus },
    { prisma, access },
  ) => {
    if (!(await canReadResource(prisma, access, resourceType, resourceId))) return []
    return prisma.document.findMany({
      where: {
        resourceType,
        resourceId,
        type: type ?? undefined,
        ...notDeleted,
        ...documentStatusWhere(filterByStatus),
        ...readableTypes(access),
      },
      orderBy: [...documentOrder],
    })
  },
  documents: (_parent, { namespacePrefix, filterByStatus, tagIds }, { prisma, access }) =>
    prisma.document.findMany({
      where: { ...genericDocuments(namespacePrefix, filterByStatus, access), ...hasTags(tagIds) },
      orderBy: [...documentOrder],
    }),
  document: async (_parent, { id }, { prisma, access }) => {
    const document = await prisma.document.findFirst({ where: { id, ...notDeleted } })
    if (document?.type === 'INVOICE' && !access.isAdmin) {
      throw forbidden('Only admins can see invoices.')
    }
    if (document?.resourceType && document.resourceId) {
      const allowed = await canReadResource(
        prisma,
        access,
        document.resourceType,
        document.resourceId,
      )
      if (!allowed) throw forbidden('You do not have permission to see this document.')
    }
    return document
  },
  documentFolders: async (_parent, { namespacePrefix, filterByStatus }, { prisma, access }) => {
    const documents = await prisma.document.findMany({
      where: genericDocuments(namespacePrefix, filterByStatus, access),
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
  createDocumentUpload: async (_parent, { input }, { fileStorage }) => {
    // Browsers report an empty type for files they don't recognize.
    const reported = input.contentType?.trim().toLowerCase() ?? ''
    const contentType = reported.length > 0 ? reported : 'application/octet-stream'
    if (!CONTENT_TYPE.test(contentType)) {
      throw badUserInput('contentType must look like "type/subtype", e.g. application/pdf.')
    }
    if (!Number.isInteger(input.sizeBytes) || input.sizeBytes < 1) {
      throw badUserInput('sizeBytes must be at least 1.')
    }
    if (input.sizeBytes > DOCUMENT_MAX_BYTES) {
      throw badUserInput('Files can be at most 25 MB.')
    }
    return createStoredUpload(requireStorage(fileStorage, 'Document'), {
      path: `documents/${randomUUID()}/${safeFileName(input.fileName)}`,
      contentType,
      maxBytes: input.sizeBytes,
      expiresInSeconds: DOCUMENT_UPLOAD_SECONDS,
    })
  },
  createDocument: async (_parent, { input: { sections, ...input } }, { prisma, fileStorage }) => {
    checkPath(input.namespacePrefix)
    await checkResource(prisma, input.resourceType ?? null, input.resourceId ?? null)
    await checkStoredFile(input.url, fileStorage)
    return prisma.document.create({
      data: {
        ...input,
        type: input.type ?? undefined,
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
  updateDocument: async (_parent, { id, input }, { prisma, fileStorage }) => {
    if (input.namespacePrefix != null) checkPath(input.namespacePrefix)
    const current = await liveDocument(prisma, id)
    // A replaced file stays in storage: files are never deleted.
    if (input.url != null && input.url !== current.url)
      await checkStoredFile(input.url, fileStorage)
    if (input.resourceType !== undefined || input.resourceId !== undefined) {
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
        type: notNull(input.type, 'type'),
        title: notNull(input.title, 'title'),
        description: input.description,
        url: notNull(input.url, 'url'),
        sortOrder: notNull(input.sortOrder, 'sortOrder'),
        resourceType: input.resourceType,
        resourceId: input.resourceId,
      },
    })
  },
  // Marks it deleted; the row, its sections and its file are kept (see notDeleted).
  deleteDocument: async (_parent, { id }, { prisma }) => {
    await liveDocument(prisma, id)
    return prisma.document.update({
      where: { id },
      data: { deletedAt: new Date(), taggings: { deleteMany: {} } },
    })
  },
  archiveDocument: async (_parent, { id, archivedAt }, { prisma }) => {
    if (archivedAt && archivedAt.getTime() > Date.now()) {
      throw badUserInput('archivedAt cannot be in the future.')
    }
    const document = await liveDocument(prisma, id)
    if (document.archivedAt) return document
    return prisma.document.update({ where: { id }, data: { archivedAt: archivedAt ?? new Date() } })
  },
  unarchiveDocument: async (_parent, { id }, { prisma }) => {
    await liveDocument(prisma, id)
    return prisma.document.update({ where: { id }, data: { archivedAt: null } })
  },

  addDocumentSection: async (_parent, { input }, { prisma }) => {
    await liveDocument(prisma, input.documentId)
    return prisma.documentSection.create({
      data: { ...input, sortOrder: input.sortOrder ?? undefined },
    })
  },
  updateDocumentSection: async (_parent, { id, input }, { prisma }) => {
    await liveSection(prisma, id)
    return prisma.documentSection.update({
      where: { id },
      data: {
        label: notNull(input.label, 'label'),
        title: notNull(input.title, 'title'),
        url: notNull(input.url, 'url'),
        sortOrder: notNull(input.sortOrder, 'sortOrder'),
      },
    })
  },
  removeDocumentSection: async (_parent, { id }, { prisma }) => {
    await liveSection(prisma, id)
    return prisma.documentSection.delete({ where: { id } })
  },
}

/** A section of a document that hasn't been deleted, or NOT_FOUND. */
async function liveSection(prisma: PrismaClient, id: string): Promise<void> {
  const section = await prisma.documentSection.findFirst({
    where: { id, document: notDeleted },
    select: { id: true },
  })
  if (!section) throw notFound()
}

export const Document: DocumentResolvers = {
  tags: async (document, _args, { prisma }) =>
    toTags(await prisma.document.findUnique({ where: { id: document.id } }).taggings(tagList)),
  folderName: (document) => folderName(document.namespacePrefix),
  url: (document, _args, { apiUrl }) => fileUrl(document.url, apiUrl),
  requiresSignIn: (document) => isStoredFile(document.url),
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
  building: (document, _args, { prisma }) =>
    document.resourceType === 'BUILDING' && document.resourceId
      ? prisma.building.findUnique({ where: { id: document.resourceId } })
      : null,
  committee: (document, _args, { prisma }) =>
    document.resourceType === 'COMMITTEE' && document.resourceId
      ? prisma.committee.findUnique({ where: { id: document.resourceId } })
      : null,
  project: (document, _args, { prisma }) =>
    document.resourceType === 'PROJECT' && document.resourceId
      ? prisma.project.findUnique({ where: { id: document.resourceId } })
      : null,
  vendor: (document, _args, { prisma }) =>
    document.resourceType === 'VENDOR' && document.resourceId
      ? prisma.vendor.findUnique({ where: { id: document.resourceId } })
      : null,
  transaction: (document, _args, { prisma }) =>
    document.resourceType === 'TRANSACTION' && document.resourceId
      ? prisma.transaction.findUnique({
          where: { id: document.resourceId },
          include: transactionInclude,
        })
      : null,
  transactionGroup: (document, _args, { prisma }) =>
    document.resourceType === 'TRANSACTION_GROUP' && document.resourceId
      ? prisma.transactionGroup.findUnique({ where: { id: document.resourceId } })
      : null,
}
