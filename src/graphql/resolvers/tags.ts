import type { Prisma, PrismaClient, Tag } from '../../generated/prisma/client.ts'
import { badUserInput, conflict, knownPrismaError, notFound, notNull } from '../errors.ts'
import type {
  MutationResolvers,
  QueryResolvers,
  TaggableType,
} from '../generated/resolvers-types.ts'
import { requiredText } from '../inputChecks.ts'

/** Arguments for a record's `taggings` relation. Prisma batches it across a list of records. */
export const tagList = {
  include: { tag: true },
  orderBy: { tag: { name: 'asc' } },
} as const satisfies Prisma.TaggingFindManyArgs

export const toTags = (taggings: { tag: Tag }[] | null) => (taggings ?? []).map(({ tag }) => tag)

/** Records with every one of these tags; no filter without any. */
export const hasTags = (tagIds: string[] | null | undefined) =>
  tagIds?.length ? { AND: tagIds.map((tagId) => ({ taggings: { some: { tagId } } })) } : {}

const tagName = (name: string) => requiredText(name, 'name').replace(/\s+/g, ' ')

/** The database compares names without case; this says so instead of the generic CONFLICT. */
async function saveNamed(name: string | undefined, save: () => Promise<Tag>): Promise<Tag> {
  try {
    return await save()
  } catch (error) {
    if (name !== undefined && knownPrismaError(error)?.code === 'CONFLICT') {
      throw conflict(`There is already a tag named "${name}", ignoring case. It may be archived.`)
    }
    throw error
  }
}

const recordOf = (type: TaggableType, id: string) =>
  ({
    PROJECT: { projectId: id },
    VENDOR: { vendorId: id },
    DOCUMENT: { documentId: id },
    TRANSACTION: { transactionId: id },
  })[type]

async function recordExists(tx: Prisma.TransactionClient, type: TaggableType, id: string) {
  const where = { id }
  const count = await {
    PROJECT: () => tx.project.count({ where }),
    VENDOR: () => tx.vendor.count({ where }),
    DOCUMENT: () => tx.document.count({ where: { id, deletedAt: null } }),
    TRANSACTION: () => tx.transaction.count({ where }),
  }[type]()
  return count > 0
}

const setArchivedAt = async (prisma: PrismaClient, id: string, archivedAt: Date | null) => {
  const tag = await prisma.tag.findUnique({ where: { id } })
  if (!tag) throw notFound()
  if (archivedAt && tag.archivedAt) return tag
  return prisma.tag.update({ where: { id }, data: { archivedAt } })
}

export const tagQueries: QueryResolvers = {
  tags: (_parent, { filterByStatus }, { prisma }) =>
    prisma.tag.findMany({
      where:
        filterByStatus === 'ALL'
          ? {}
          : { archivedAt: filterByStatus === 'ARCHIVED' ? { not: null } : null },
      orderBy: { name: 'asc' },
    }),
}

export const tagMutations: MutationResolvers = {
  createTag: (_parent, { input }, { prisma }) => {
    const name = tagName(input.name)
    return saveNamed(name, () => prisma.tag.create({ data: { ...input, name } }))
  },
  updateTag: (_parent, { id, input }, { prisma }) => {
    const given = notNull(input.name, 'name')
    const name = given === undefined ? undefined : tagName(given)
    return saveNamed(name, () =>
      prisma.tag.update({ where: { id }, data: { name, description: input.description } }),
    )
  },
  archiveTag: (_parent, { id }, { prisma }) => setArchivedAt(prisma, id, new Date()),
  unarchiveTag: (_parent, { id }, { prisma }) => setArchivedAt(prisma, id, null),
  deleteTag: async (_parent, { id }, { prisma }) => {
    if ((await prisma.tagging.count({ where: { tagId: id } })) > 0) {
      throw conflict('This tag is in use. Archive it instead.')
    }
    return prisma.tag.delete({ where: { id } })
  },
  setTags: (_parent, { type, id, tagIds }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const record = recordOf(type, id)
      if (!(await recordExists(tx, type, id))) throw notFound()
      const tags = await tx.tag.findMany({
        where: { id: { in: tagIds } },
        include: { taggings: { where: record, select: { id: true } } },
        orderBy: { name: 'asc' },
      })
      if (tags.length < new Set(tagIds).size) {
        throw badUserInput('There is no tag with one of these ids.')
      }
      const archived = tags.find((tag) => tag.archivedAt && tag.taggings.length === 0)
      if (archived) {
        throw badUserInput(`The tag "${archived.name}" is archived. Unarchive it first.`)
      }
      await tx.tagging.deleteMany({ where: { ...record, tagId: { notIn: tagIds } } })
      await tx.tagging.createMany({
        data: tags.map((tag) => ({ ...record, tagId: tag.id })),
        skipDuplicates: true,
      })
      return tags
    }),
}
