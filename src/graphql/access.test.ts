import { describe, expect, it } from 'vitest'
import type { AuthUser } from '../auth/authService.ts'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { expectGraphQLError, mockPrisma } from '../test/helpers.ts'
import { createAccess } from './access.ts'

const resident: AuthUser = {
  id: 'u1',
  name: 'Jane',
  email: 'jane@example.com',
  isAdmin: false,
  personId: 'p1',
}
const admin: AuthUser = { ...resident, id: 'admin', isAdmin: true, personId: null }
const guest: AuthUser = {
  id: 'sign-in-link:l1',
  name: 'Guest',
  email: '',
  isAdmin: false,
  readsEverything: true,
  personId: null,
  signInLinkId: 'l1',
}

function setup(user: AuthUser | null) {
  const prisma = mockPrisma()
  prisma.unitOwner.findMany.mockResolvedValue([{ unitId: 'u-owned' }])
  prisma.unitResident.findMany.mockResolvedValue([{ unitId: 'u-lived' }])
  return { prisma, access: createAccess(prisma as unknown as PrismaClient, user) }
}

describe('createAccess', () => {
  it('a resident reads the units they own or live in, and only their own person', async () => {
    const { prisma, access } = setup(resident)
    expect(access.readsEverything).toBe(false)
    expect(access.isAdmin).toBe(false)
    await expect(access.canReadUnit('u-owned')).resolves.toBe(true)
    await expect(access.canReadUnit('u-lived')).resolves.toBe(true)
    await expect(access.canReadUnit('u-other')).resolves.toBe(false)
    expect(access.canReadPerson('p1')).toBe(true)
    expect(access.canReadPerson('p2')).toBe(false)
    expect(prisma.unitOwner.findMany).toHaveBeenCalledOnce()
    // An archived person's links don't count.
    expect(prisma.unitOwner.findMany).toHaveBeenCalledWith({
      where: { personId: 'p1', person: { archivedAt: null } },
      select: { unitId: true },
    })
  })

  it('a resident is FORBIDDEN from admin-only data', async () => {
    const { access } = setup(resident)
    await expectGraphQLError(
      Promise.resolve().then(() => {
        access.requireAdmin()
      }),
      'FORBIDDEN',
    )
    await expectGraphQLError(
      Promise.resolve().then(() => {
        access.requireAdminAccount()
      }),
      'FORBIDDEN',
    )
  })

  it('an account without a person reads shared data only', async () => {
    const { prisma, access } = setup({ ...resident, personId: null })
    await expect(access.canReadUnit('u-owned')).resolves.toBe(false)
    expect(access.canReadPerson('p1')).toBe(false)
    expect(prisma.unitOwner.findMany).not.toHaveBeenCalled()
  })

  it('an admin reads everything without any lookup', async () => {
    const { prisma, access } = setup(admin)
    expect(access.readsEverything).toBe(true)
    expect(access.isAdmin).toBe(true)
    await expect(access.canReadUnit('u-other')).resolves.toBe(true)
    expect(access.canReadPerson('p2')).toBe(true)
    expect(() => {
      access.requireAdmin()
    }).not.toThrow()
    expect(() => {
      access.requireAdminAccount()
    }).not.toThrow()
    expect(prisma.unitOwner.findMany).not.toHaveBeenCalled()
  })

  it('a sign-in link guest reads everything but is not an admin account', async () => {
    const { access } = setup(guest)
    expect(access.isAdmin).toBe(false)
    await expect(access.canReadUnit('u-other')).resolves.toBe(true)
    expect(() => {
      access.requireAdmin()
    }).not.toThrow()
    expect(() => {
      access.requireAdminAccount()
    }).toThrow(/Only admins/)
  })

  it('anonymous reads nothing private', async () => {
    const { access } = setup(null)
    await expect(access.canReadUnit('u-owned')).resolves.toBe(false)
    expect(access.canReadPerson('p1')).toBe(false)
  })
})
