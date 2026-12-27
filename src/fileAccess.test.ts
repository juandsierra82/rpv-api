import type { Request, Response } from 'express'
import { describe, expect, it, vi } from 'vitest'
import type { AuthUser } from './auth/authService.ts'
import type { PrismaClient } from './generated/prisma/client.ts'
import { fileAccess } from './fileAccess.ts'
import { mockPrisma } from './test/helpers.ts'

const resident: AuthUser = {
  id: 'u1',
  name: 'Jane',
  email: 'jane@example.com',
  isAdmin: false,
  personId: 'p1',
}

async function open(prisma: ReturnType<typeof mockPrisma>, path: string, user: AuthUser) {
  const res = {
    locals: { currentUser: user },
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  }
  const { promise, resolve } = Promise.withResolvers<'next' | number>()
  res.json.mockImplementation(() => {
    resolve(res.status.mock.calls[0]?.[0] as number)
  })
  fileAccess(prisma as unknown as PrismaClient)(
    { path } as unknown as Request,
    res as unknown as Response,
    () => {
      resolve('next')
    },
  )
  return { result: await promise, prisma }
}

describe('fileAccess', () => {
  it("serves generic documents' files to any signed-in user", async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([])
    const { result } = await open(prisma, '/bylaws/rules%20v2.pdf', resident)
    expect(result).toBe('next')
    expect(prisma.document.findMany).toHaveBeenCalledWith({
      where: {
        url: '/files/bylaws/rules v2.pdf',
        OR: [{ resourceType: { not: null } }, { type: 'INVOICE' }],
      },
      select: { type: true, resourceType: true, resourceId: true },
    })
  })

  it("serves a unit's file to people of that unit and 403s everyone else", async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([{ resourceType: 'UNIT', resourceId: 'u-304' }])
    prisma.unitOwner.findMany.mockResolvedValue([{ unitId: 'u-304' }])
    prisma.unitResident.findMany.mockResolvedValue([])
    expect((await open(prisma, '/units/304/lease.pdf', resident)).result).toBe('next')

    prisma.unitOwner.findMany.mockResolvedValue([])
    expect((await open(prisma, '/units/304/lease.pdf', resident)).result).toBe(403)
  })

  it("serves a person's file only to that person or an admin", async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([{ resourceType: 'PERSON', resourceId: 'p2' }])
    expect((await open(prisma, '/people/p2.pdf', resident)).result).toBe(403)
    expect((await open(prisma, '/people/p2.pdf', { ...resident, isAdmin: true })).result).toBe(
      'next',
    )
  })

  it.each(['BUILDING', 'COMMITTEE', 'PROJECT', 'VENDOR'])(
    "serves a %s's file to any signed-in user",
    async (resourceType) => {
      const prisma = mockPrisma()
      prisma.document.findMany.mockResolvedValue([{ resourceType, resourceId: 'r1' }])
      expect((await open(prisma, '/minutes/january.pdf', resident)).result).toBe('next')
    },
  )

  it("serves a transaction group's file only to an admin", async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([
      { resourceType: 'TRANSACTION_GROUP', resourceId: 'g1' },
    ])
    const admin = { ...resident, isAdmin: true }
    expect((await open(prisma, '/invoices/roof.pdf', resident)).result).toBe(403)
    expect((await open(prisma, '/invoices/roof.pdf', admin)).result).toBe('next')
  })

  it.each([
    ["a project's", { resourceType: 'PROJECT', resourceId: 'pr1' }],
    ['a generic', { resourceType: null, resourceId: null }],
  ])('serves %s invoice only to an admin, not to a guest', async (_case, resource) => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([{ type: 'INVOICE', ...resource }])
    const path = '/documents/roof.pdf'
    const guest = { ...resident, readsEverything: true }
    expect((await open(prisma, path, resident)).result).toBe(403)
    expect((await open(prisma, path, guest)).result).toBe(403)
    expect((await open(prisma, path, { ...resident, isAdmin: true })).result).toBe('next')
  })

  it('403s a malformed path', async () => {
    const prisma = mockPrisma()
    expect((await open(prisma, '/%E0%A4%A', resident)).result).toBe(403)
    expect(prisma.document.findMany).not.toHaveBeenCalled()
  })
})
