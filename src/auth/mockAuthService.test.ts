import type { Request } from 'express'
import { describe, expect, it } from 'vitest'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { mockPrisma } from '../test/helpers.ts'
import { createMockAuthService } from './mockAuthService.ts'

const SECRET = 'x'.repeat(40)
const row = {
  id: 'u1',
  email: 'jane@example.com',
  name: 'Jane',
  isAdmin: false,
  personId: 'p1',
}
const request = (token?: string) =>
  ({ headers: token ? { authorization: `Bearer ${token}` } : {} }) as unknown as Request

function setup() {
  const prisma = mockPrisma()
  return { prisma, service: createMockAuthService(prisma as unknown as PrismaClient, SECRET, 60) }
}

describe('mock auth service', () => {
  it('rejects a short secret', () => {
    expect(() =>
      createMockAuthService(mockPrisma() as unknown as PrismaClient, 'short', 60),
    ).toThrow(/32 characters/)
  })

  it('logs in only emails in the users table (case-insensitive)', async () => {
    const { prisma, service } = setup()
    prisma.user.findUnique.mockResolvedValueOnce(row).mockResolvedValueOnce(null)
    const result = await service.login?.('Jane@Example.com')
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: 'jane@example.com' },
      include: { person: { select: { archivedAt: true } } },
    })
    expect(result?.user).toEqual({ ...row })
    await expect(service.login?.('stranger@example.com')).resolves.toBeNull()
  })

  it('authenticates its own token and re-reads the user each time', async () => {
    const { prisma, service } = setup()
    prisma.user.findUnique.mockResolvedValue(row)
    const result = await service.login?.('jane@example.com')
    await expect(service.authenticate(request(result?.token))).resolves.toEqual(row)
    expect(prisma.user.findUnique).toHaveBeenLastCalledWith({
      where: { id: 'u1' },
      include: { person: { select: { archivedAt: true } } },
    })

    prisma.user.findUnique.mockResolvedValue(null)
    await expect(service.authenticate(request(result?.token))).resolves.toBeNull()
  })

  it("an archived person's account can't sign in", async () => {
    const { prisma, service } = setup()
    prisma.user.findUnique.mockResolvedValue({ ...row, person: { archivedAt: new Date() } })
    await expect(service.login?.('jane@example.com')).resolves.toBeNull()
  })

  it('uses the email as the name when the user has none', async () => {
    const { prisma, service } = setup()
    prisma.user.findUnique.mockResolvedValue({ ...row, name: null })
    const result = await service.login?.('jane@example.com')
    expect(result?.user.name).toBe('jane@example.com')
  })

  it('rejects a missing, malformed or foreign token', async () => {
    const { service } = setup()
    const { prisma: otherPrisma } = setup()
    otherPrisma.user.findUnique.mockResolvedValue(row)
    const foreign = await createMockAuthService(
      otherPrisma as unknown as PrismaClient,
      'y'.repeat(40),
      60,
    ).login?.('jane@example.com')
    await expect(service.authenticate(request())).resolves.toBeNull()
    await expect(service.authenticate(request('not-a-jwt'))).resolves.toBeNull()
    await expect(service.authenticate(request(foreign?.token))).resolves.toBeNull()
  })
})
