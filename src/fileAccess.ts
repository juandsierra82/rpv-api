import type { RequestHandler } from 'express'
import type { PrismaClient } from './generated/prisma/client.ts'
import { createAccess } from './graphql/access.ts'
import { canReadResource } from './graphql/resolvers/documents.ts'

/**
 * For /files: a file that belongs to a document of e.g. a unit follows the same read rules as the
 * document itself (403 otherwise), and an invoice's file is for admins only. Other generic documents' files are open to any signed-in user.
 */
export function fileAccess(prisma: PrismaClient): RequestHandler {
  return (req, res, next) => {
    const check = async () => {
      let path: string
      try {
        path = decodeURIComponent(req.path)
      } catch {
        return false
      }
      const url = `/files${path}`
      const owners = await prisma.document.findMany({
        where: { url, OR: [{ resourceType: { not: null } }, { type: 'INVOICE' }] },
        select: { type: true, resourceType: true, resourceId: true },
      })
      if (owners.length === 0) return true
      const access = createAccess(prisma, res.locals.currentUser)
      for (const { type, resourceType, resourceId } of owners) {
        if (type === 'INVOICE' && !access.isAdmin) continue
        if (!resourceType || !resourceId) return true
        if (await canReadResource(prisma, access, resourceType, resourceId)) return true
      }
      return false
    }
    check().then(
      (allowed) => {
        if (allowed) next()
        else res.status(403).json({ error: 'You do not have permission to open this file.' })
      },
      (error: unknown) => {
        next(error)
      },
    )
  }
}
