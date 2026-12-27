import { describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { mockPrisma } from '../test/helpers.ts'
import { createAssignmentsByProject } from './assignmentsByProject.ts'
import { createBatchLoader } from './batchLoader.ts'
import { createNotesByRecord } from './notesByRecord.ts'
import { createTransactionsByTransactee } from './transactionsByTransactee.ts'

interface Row {
  parentId: string
  name: string
}

describe('createBatchLoader', () => {
  it('loads every id asked for in one tick with a single call, once each', async () => {
    const rows = [
      { parentId: 'a', name: '1' },
      { parentId: 'b', name: '2' },
      { parentId: 'a', name: '3' },
    ]
    const loadRows = vi.fn<(ids: string[]) => Promise<Row[]>>().mockResolvedValue(rows)
    const load = createBatchLoader(loadRows, (row) => row.parentId)
    await expect(Promise.all([load('a'), load('b'), load('none'), load('a')])).resolves.toEqual([
      [rows[0], rows[2]],
      [rows[1]],
      [],
      [rows[0], rows[2]],
    ])
    expect(loadRows).toHaveBeenCalledExactlyOnceWith(['a', 'b', 'none'])
  })

  it('reads again later, so a mutation sees fresh rows', async () => {
    const loadRows = vi.fn<(ids: string[]) => Promise<Row[]>>().mockResolvedValue([])
    const load = createBatchLoader(loadRows, (row) => row.parentId)
    await load('a')
    await load('a')
    expect(loadRows).toHaveBeenCalledTimes(2)
  })

  it('fails everyone waiting when the query fails, then works again', async () => {
    const problem = new Error('database down')
    const loadRows = vi
      .fn<(ids: string[]) => Promise<Row[]>>()
      .mockRejectedValueOnce(problem)
      .mockResolvedValue([])
    const load = createBatchLoader(loadRows, (row) => row.parentId)
    const results = await Promise.allSettled([load('a'), load('b')])
    expect(results).toEqual([
      { status: 'rejected', reason: problem },
      { status: 'rejected', reason: problem },
    ])
    await expect(load('a')).resolves.toEqual([])
  })
})

describe('the record loaders', () => {
  const client = (prisma: ReturnType<typeof mockPrisma>) => prisma as unknown as PrismaClient

  it('notes: one query for many projects, with the authors, newest first', async () => {
    const prisma = mockPrisma()
    const note = { id: 'n1', notableId: 'pr2' }
    prisma.note.findMany.mockResolvedValue([note])
    const load = createNotesByRecord(client(prisma))
    await expect(Promise.all([load('PROJECT', 'pr1'), load('PROJECT', 'pr2')])).resolves.toEqual([
      [],
      [note],
    ])
    expect(prisma.note.findMany).toHaveBeenCalledExactlyOnceWith({
      where: { notableType: 'PROJECT', notableId: { in: ['pr1', 'pr2'] } },
      include: { user: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    })
  })

  it('transactions: units and projects in separate queries, with their groups', async () => {
    const prisma = mockPrisma()
    prisma.transaction.findMany.mockResolvedValue([])
    const load = createTransactionsByTransactee(client(prisma))
    await Promise.all([load('UNIT', 'x'), load('UNIT', 'y'), load('PROJECT', 'x')])
    expect(prisma.transaction.findMany).toHaveBeenCalledTimes(2)
    for (const where of [
      { transacteeType: 'UNIT', transacteeId: { in: ['x', 'y'] } },
      { transacteeType: 'PROJECT', transacteeId: { in: ['x'] } },
    ]) {
      expect(prisma.transaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where,
          include: { group: { include: { reversedBy: { select: { id: true } } } } },
        }),
      )
    }
  })

  it('assignments: one query for many projects, with the vendors', async () => {
    const prisma = mockPrisma()
    prisma.vendorAssignment.findMany.mockResolvedValue([])
    const load = createAssignmentsByProject(client(prisma))
    await Promise.all([load('pr1'), load('pr2')])
    expect(prisma.vendorAssignment.findMany).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        where: { projectId: { in: ['pr1', 'pr2'] } },
        include: { vendor: true },
      }),
    )
  })
})
