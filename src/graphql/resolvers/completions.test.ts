import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  prismaError,
  run,
  type MockPrisma,
} from '../../test/helpers.ts'
import { Completion, completionMutations } from './completions.ts'
import { Project, Workflow, WorkflowStep } from './projects.ts'

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const admin = { id: 'u1', name: 'Ana', email: 'ana@example.com', isAdmin: true, personId: null }
const monthly = {
  id: 'r1',
  repeatStartDate: day('2027-01-01'),
  repeatEvery: 1,
  repeatUnit: 'MONTH',
  repeatWeek: null,
  projectedEndDate: null as Date | null,
  actualEndDate: null,
  completions: [{ dueDate: day('2027-01-01') }],
}
const add = (prisma: MockPrisma, input: object = {}) =>
  run(
    completionMutations.addCompletion,
    {},
    { input: { type: 'PROJECT', id: 'r1', ...input } },
    mockContext(prisma, { currentUser: admin }),
  )
function projectDb(record: object | null = monthly) {
  const prisma = mockPrisma()
  prisma.project.findUnique.mockResolvedValue(record)
  return prisma
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-03-15T15:30:00.000Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('addCompletion', () => {
  it.each([
    ['PROJECT', 'project', 'projectId'],
    ['WORKFLOW', 'workflow', 'workflowId'],
    ['STEP', 'workflowStep', 'stepId'],
  ] as const)(
    'marks the next due date of a %s, done today by the caller',
    async (type, model, column) => {
      const prisma = mockPrisma()
      prisma[model].findUnique.mockResolvedValue(monthly)
      await add(prisma, { type })
      expect(prisma.completion.create).toHaveBeenCalledWith({
        data: {
          [column]: 'r1',
          dueDate: day('2027-02-01'),
          completedDate: day('2027-03-15'),
          markedById: 'u1',
        },
      })
    },
  )

  it('takes another due date and the day it was really done', async () => {
    const prisma = projectDb()
    await add(prisma, { dueDate: day('2027-04-01'), completedDate: day('2027-03-10') })
    expect(prisma.completion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        dueDate: day('2027-04-01'),
        completedDate: day('2027-03-10'),
      }) as object,
    })
  })

  it.each([
    ['a date that is not due', monthly, { dueDate: day('2027-02-02') }, /not one of its due dates/],
    ['a future completedDate', monthly, { completedDate: day('2027-03-16') }, /future/],
    ['a missing record', null, {}, /There is no project/],
    ['one that does not repeat', { ...monthly, repeatStartDate: null }, {}, /does not repeat/],
    [
      'one with none left',
      { ...monthly, projectedEndDate: day('2027-01-15') },
      {},
      /no due dates left/,
    ],
  ])('rejects %s', async (_case, record, input, message) => {
    const prisma = projectDb(record)
    await expectGraphQLError(add(prisma, input), 'BAD_USER_INPUT', message)
    expect(prisma.completion.create).not.toHaveBeenCalled()
  })

  it('is a CONFLICT when already done, and passes other errors on', async () => {
    const prisma = projectDb()
    prisma.completion.create.mockRejectedValueOnce(prismaError('P2002'))
    await expectGraphQLError(add(prisma), 'CONFLICT', 'This due date is already marked done.')
    const other = prismaError('P2024')
    prisma.completion.create.mockRejectedValueOnce(other)
    await expect(add(prisma)).rejects.toBe(other)
  })
})

describe('removeCompletion', () => {
  it('deletes by id', async () => {
    const prisma = mockPrisma()
    await run(completionMutations.removeCompletion, {}, { id: 'c1' }, mockContext(prisma))
    expect(prisma.completion.delete).toHaveBeenCalledWith({ where: { id: 'c1' } })
  })
})

describe('schedule fields', () => {
  it.each([
    ['project', Project],
    ['workflow', Workflow],
    ['workflowStep', WorkflowStep],
  ] as const)('a %s has its completions and next due date', async (model, resolvers) => {
    const prisma = mockPrisma()
    const completions = mockRelation(prisma[model], 'completions', monthly.completions)
    const context = mockContext(prisma)
    await expect(run(resolvers.completions, monthly, {}, context)).resolves.toBe(
      monthly.completions,
    )
    await expect(run(resolvers.nextDueDate, monthly, {}, context)).resolves.toEqual(
      day('2027-02-01'),
    )
    expect(completions).toHaveBeenCalledWith({ orderBy: { dueDate: 'desc' } })
  })

  it('schedule is what the website shows, or null', () => {
    const context = mockContext(mockPrisma())
    return Promise.all([
      expect(run(Project.schedule, monthly, {}, context)).resolves.toEqual({
        startDate: day('2027-01-01'),
        frequency: 'MONTHLY',
        on: 'SAME_DATE',
        label: 'The 1st of every month',
      }),
      expect(
        run(Project.schedule, { ...monthly, repeatStartDate: null }, {}, context),
      ).resolves.toBeNull(),
    ])
  })

  it('nextDueDate needs no query when it does not repeat', async () => {
    const prisma = mockPrisma()
    await expect(
      run(Project.nextDueDate, { ...monthly, repeatStartDate: null }, {}, mockContext(prisma)),
    ).resolves.toBeNull()
    expect(prisma.project.findUnique).not.toHaveBeenCalled()
  })

  it('markedBy is null when the account is gone', async () => {
    const prisma = mockPrisma()
    await expect(
      run(Completion.markedBy, { markedById: null }, {}, mockContext(prisma)),
    ).resolves.toBeNull()
    await run(Completion.markedBy, { markedById: 'u1' }, {}, mockContext(prisma))
    expect(prisma.user.findUnique).toHaveBeenCalledExactlyOnceWith({ where: { id: 'u1' } })
  })
})
