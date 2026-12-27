import { describe, expect, it } from 'vitest'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { mockPrisma } from '../test/helpers.ts'
import { createDocumentsByResource } from './documentsByResource.ts'

describe('createDocumentsByResource', () => {
  it('loads every resource requested in one tick with a single query per type', async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([
      { id: 'd1', resourceId: 'u1' },
      { id: 'd2', resourceId: 'u2' },
      { id: 'd3', resourceId: 'u1' },
    ])
    const load = createDocumentsByResource(prisma as unknown as PrismaClient, { isAdmin: true })

    const [u1, u2, u3, again] = await Promise.all([
      load('UNIT', 'u1'),
      load('UNIT', 'u2'),
      load('UNIT', 'u3'),
      load('UNIT', 'u1'),
    ])

    expect(prisma.document.findMany).toHaveBeenCalledOnce()
    expect(prisma.document.findMany).toHaveBeenCalledWith({
      where: { resourceType: 'UNIT', resourceId: { in: ['u1', 'u2', 'u3'] }, deletedAt: null },
      orderBy: [{ namespacePrefix: 'asc' }, { sortOrder: 'asc' }, { title: 'asc' }],
    })
    expect(u1).toEqual([
      { id: 'd1', resourceId: 'u1' },
      { id: 'd3', resourceId: 'u1' },
    ])
    expect(u2).toEqual([{ id: 'd2', resourceId: 'u2' }])
    expect(u3).toEqual([])
    expect(again).toBe(u1)
  })

  it('keeps resource types in separate queries', async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([])
    const load = createDocumentsByResource(prisma as unknown as PrismaClient, { isAdmin: true })
    await Promise.all([load('UNIT', 'x'), load('PERSON', 'x')])
    expect(prisma.document.findMany).toHaveBeenCalledTimes(2)
  })

  it('leaves invoices out for anyone but an admin', async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([])
    await createDocumentsByResource(prisma as unknown as PrismaClient, { isAdmin: false })(
      'PROJECT',
      'pr1',
    )
    expect(prisma.document.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          resourceType: 'PROJECT',
          resourceId: { in: ['pr1'] },
          deletedAt: null,
          NOT: { type: 'INVOICE' },
        },
      }),
    )
  })

  it('starts a new batch after the previous one ran', async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([])
    const load = createDocumentsByResource(prisma as unknown as PrismaClient, { isAdmin: true })
    await load('UNIT', 'u1')
    await load('UNIT', 'u2')
    expect(prisma.document.findMany).toHaveBeenCalledTimes(2)
  })

  it('rejects every request in a batch when the query fails', async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockRejectedValue(new Error('database down'))
    const load = createDocumentsByResource(prisma as unknown as PrismaClient, { isAdmin: true })
    const results = await Promise.allSettled([load('UNIT', 'u1'), load('UNIT', 'u2')])
    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
  })
})
