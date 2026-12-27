import type { AuthUser } from '../auth/authService.ts'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { forbidden } from './errors.ts'

/**
 * What the current request may read. Writes are checked once for every mutation in authPlugin.
 * - Admins and sign-in link guests read everything.
 * - Everyone else reads shared data, plus the private data (ledger, balance, documents) of the
 *   units their person owns or lives in, and their own person's documents.
 */
export interface Access {
  /** True for admins and sign-in link guests. */
  readonly readsEverything: boolean
  /** True for admin accounts only. Project notes and invoices are for them. */
  readonly isAdmin: boolean
  /** Throws FORBIDDEN unless the caller reads everything. */
  requireAdmin: () => void
  /** Throws FORBIDDEN unless the caller is an admin account. */
  requireAdminAccount: () => void
  canReadUnit: (unitId: string) => Promise<boolean>
  canReadPerson: (personId: string) => boolean
}

export function createAccess(prisma: PrismaClient, user: AuthUser | null): Access {
  const readsEverything = user?.isAdmin === true || user?.readsEverything === true
  let ownUnitIds: Promise<Set<string>> | undefined

  const loadOwnUnitIds = async (personId: string): Promise<Set<string>> => {
    // An archived person's links are hidden, so they don't give access either.
    const where = { personId, person: { archivedAt: null } }
    const select = { unitId: true }
    const [owned, lived] = await Promise.all([
      prisma.unitOwner.findMany({ where, select }),
      prisma.unitResident.findMany({ where, select }),
    ])
    return new Set([...owned, ...lived].map((link) => link.unitId))
  }

  return {
    readsEverything,
    isAdmin: user?.isAdmin === true,
    requireAdmin() {
      if (!readsEverything) throw forbidden('Only admins can see this.')
    },
    requireAdminAccount() {
      if (!user?.isAdmin) throw forbidden('Only admins can do this.')
    },
    async canReadUnit(unitId) {
      if (readsEverything) return true
      if (!user?.personId) return false
      ownUnitIds ??= loadOwnUnitIds(user.personId)
      return (await ownUnitIds).has(unitId)
    },
    canReadPerson(personId) {
      return readsEverything || user?.personId === personId
    },
  }
}
