import type { Document, DocumentResourceType, PrismaClient } from '../generated/prisma/client.ts'

export const documentOrder = [
  { namespacePrefix: 'asc' },
  { sortOrder: 'asc' },
  { title: 'asc' },
] as const

export type DocumentsByResource = (
  resourceType: DocumentResourceType,
  resourceId: string,
) => Promise<Document[]>

type Batch = Map<string, PromiseWithResolvers<Document[]>>

/**
 * Per-request loader for Unit.documents / Person.documents. Documents link to their resource
 * without a Prisma relation, so Prisma can't batch these lookups; this collects the ids
 * requested in one tick and loads them with a single query.
 */
export function createDocumentsByResource(prisma: PrismaClient): DocumentsByResource {
  const pending = new Map<DocumentResourceType, Batch>()

  async function load(resourceType: DocumentResourceType, batch: Batch): Promise<void> {
    pending.delete(resourceType)
    try {
      const documents = await prisma.document.findMany({
        // Deleted documents never leave the database layer; archived ones are filtered by each field.
        where: { resourceType, resourceId: { in: [...batch.keys()] }, deletedAt: null },
        orderBy: [...documentOrder],
      })
      const byResource = Map.groupBy(documents, (document) => document.resourceId)
      for (const [resourceId, request] of batch) request.resolve(byResource.get(resourceId) ?? [])
    } catch (error) {
      for (const request of batch.values()) request.reject(error)
    }
  }

  return (resourceType, resourceId) => {
    let batch = pending.get(resourceType)
    if (!batch) {
      const created: Batch = new Map()
      pending.set(resourceType, created)
      setImmediate(() => void load(resourceType, created))
      batch = created
    }
    let request = batch.get(resourceId)
    if (!request) {
      request = Promise.withResolvers<Document[]>()
      batch.set(resourceId, request)
    }
    return request.promise
  }
}
