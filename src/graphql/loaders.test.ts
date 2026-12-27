import { expect, it } from 'vitest'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { mockPrisma } from '../test/helpers.ts'
import { createAssignmentsByProject } from './assignmentsByProject.ts'
import { createTransactionsByTransactee } from './transactionsByTransactee.ts'

it('assignments of several projects load in one query, with their vendors', async () => {
  const prisma = mockPrisma()
  const [first, second] = [{ projectId: 'p1' }, { projectId: 'p2' }]
  prisma.vendorAssignment.findMany.mockResolvedValue([second, first])
  const load = createAssignmentsByProject(prisma as unknown as PrismaClient)
  await expect(Promise.all([load('p1'), load('p2'), load('p3')])).resolves.toEqual([
    [first],
    [second],
    [],
  ])
  expect(prisma.vendorAssignment.findMany).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      where: { projectId: { in: ['p1', 'p2', 'p3'] } },
      include: { vendor: true },
    }),
  )
})

it('transactions load in one query per type, and a unit never gets those of a project', async () => {
  const prisma = mockPrisma()
  const entry = { transacteeId: 'x1' }
  prisma.transaction.findMany.mockImplementation(
    ({ where }: { where: { transacteeType: string } }) =>
      Promise.resolve(where.transacteeType === 'UNIT' ? [entry] : []),
  )
  const load = createTransactionsByTransactee(prisma as unknown as PrismaClient)
  await expect(
    Promise.all([load('UNIT', 'x1'), load('UNIT', 'x2'), load('PROJECT', 'x1')]),
  ).resolves.toEqual([[entry], [], []])
  expect(prisma.transaction.findMany).toHaveBeenCalledTimes(2)
  expect(prisma.transaction.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { transacteeType: 'UNIT', transacteeId: { in: ['x1', 'x2'] } },
      include: { group: { include: { reversedBy: { select: { id: true } } } } },
    }),
  )
})
