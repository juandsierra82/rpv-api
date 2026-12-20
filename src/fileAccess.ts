import type { RequestHandler } from 'express'
import type { PrismaClient } from './generated/prisma/client.ts'
import { createAccess } from './graphql/access.ts'

/**
 * For /files: a file that belongs to a unit's or person's document follows the same read rules
 * as the document itself (403 otherwise). Generic documents' files are open to any signed-in user.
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
        where: { url, resourceType: { not: null } },
        select: { resourceType: true, resourceId: true },
      })
      if (owners.length === 0) return true
      const access = createAccess(prisma, res.locals.currentUser)
      for (const { resourceType, resourceId } of owners) {
        if (!resourceId) continue
        const allowed =
          resourceType === 'UNIT'
            ? await access.canReadUnit(resourceId)
            : access.canReadPerson(resourceId)
        if (allowed) return true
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
