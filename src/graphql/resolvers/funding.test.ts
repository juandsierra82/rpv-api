import { describe, expect, it } from 'vitest'
import {
  denyAll,
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
  type MockPrisma,
} from '../../test/helpers.ts'
import { FundingDirective, fundingMutations, fundingQueries } from './funding.ts'

const mutate = (name: keyof typeof fundingMutations, args: object, prisma: MockPrisma) =>
  run(fundingMutations[name], {}, args, mockContext(prisma))

describe('funding queries', () => {
  it('list by name, and find one by id', async () => {
    const prisma = mockPrisma()
    await run(fundingQueries.fundingDirectives, {}, {}, mockContext(prisma))
    expect(prisma.fundingDirective.findMany).toHaveBeenCalledWith({ orderBy: { name: 'asc' } })
    await run(fundingQueries.fundingDirective, {}, { id: 'f1' }, mockContext(prisma))
    expect(prisma.fundingDirective.findUnique).toHaveBeenCalledWith({ where: { id: 'f1' } })
  })
})

describe('funding directive mutations', () => {
  it('create trims the name', async () => {
    const prisma = mockPrisma()
    await mutate('createFundingDirective', { input: { name: ' Roof ', amountCents: 100 } }, prisma)
    expect(prisma.fundingDirective.create).toHaveBeenCalledWith({
      data: { name: 'Roof', amountCents: 100 },
    })
  })

  it('update changes only what is sent', async () => {
    const prisma = mockPrisma()
    await mutate('updateFundingDirective', { id: 'f1', input: { amountCents: 200 } }, prisma)
    expect(prisma.fundingDirective.update).toHaveBeenCalledWith({
      where: { id: 'f1' },
      data: { name: undefined, amountCents: 200, description: undefined },
    })
  })

  it.each([
    ['createFundingDirective', { input: { name: 'Roof', amountCents: 0 } }],
    ['createFundingDirective', { input: { name: ' ', amountCents: 100 } }],
    ['updateFundingDirective', { id: 'f1', input: { amountCents: -1 } }],
    ['updateFundingDirective', { id: 'f1', input: { amountCents: null } }],
    ['updateFundingDirective', { id: 'f1', input: { name: null } }],
  ] as const)('%s rejects %j', async (name, args) => {
    const prisma = mockPrisma()
    await expectGraphQLError(mutate(name, args, prisma), 'BAD_USER_INPUT')
    expect(prisma.fundingDirective.create).not.toHaveBeenCalled()
    expect(prisma.fundingDirective.update).not.toHaveBeenCalled()
  })

  it('delete only deletes one without transactions', async () => {
    const prisma = mockPrisma()
    prisma.transaction.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0)
    await expectGraphQLError(mutate('deleteFundingDirective', { id: 'f1' }, prisma), 'CONFLICT')
    expect(prisma.fundingDirective.delete).not.toHaveBeenCalled()
    await mutate('deleteFundingDirective', { id: 'f1' }, prisma)
    expect(prisma.fundingDirective.delete).toHaveBeenCalledWith({ where: { id: 'f1' } })
  })
})

describe('setProjectFunding', () => {
  const project = { id: 'pr1' }
  interface State {
    found?: object | null
    directives?: number
    used?: object | null
  }
  function fundingDb({ found = project, directives = 2, used = null }: State = {}) {
    const prisma = mockPrisma()
    prisma.project.findUnique.mockResolvedValue(found)
    prisma.fundingDirective.count.mockResolvedValue(directives)
    prisma.transaction.findFirst.mockResolvedValue(used)
    return prisma
  }
  const args = { projectId: 'pr1', fundingDirectiveIds: ['f1', 'f2', 'f1'] }

  it('replaces the links, ignoring repeats', async () => {
    const prisma = fundingDb()
    await expect(mutate('setProjectFunding', args, prisma)).resolves.toBe(project)
    expect(prisma.projectFunding.deleteMany).toHaveBeenCalledWith({
      where: { projectId: 'pr1', fundingDirectiveId: { notIn: ['f1', 'f2'] } },
    })
    expect(prisma.projectFunding.createMany).toHaveBeenCalledWith({
      data: [
        { projectId: 'pr1', fundingDirectiveId: 'f1' },
        { projectId: 'pr1', fundingDirectiveId: 'f2' },
      ],
      skipDuplicates: true,
    })
  })

  it.each([
    ['a missing project', { found: null }, 'NOT_FOUND'],
    ['an unknown directive', { directives: 1 }, 'BAD_USER_INPUT'],
    [
      'unlinking one the project has spent from',
      { used: { fundingDirective: { name: 'Reserves' } } },
      'CONFLICT',
    ],
  ])('rejects %s', async (_case, state, code) => {
    const prisma = fundingDb(state)
    await expectGraphQLError(mutate('setProjectFunding', args, prisma), code)
    expect(prisma.projectFunding.deleteMany).not.toHaveBeenCalled()
  })
})

describe('FundingDirective fields', () => {
  it('projects unwraps its links', async () => {
    const prisma = mockPrisma()
    mockRelation(prisma.fundingDirective, 'projects', [{ project: { id: 'pr1' } }])
    await expect(
      run(FundingDirective.projects, { id: 'f1' }, {}, mockContext(prisma)),
    ).resolves.toEqual([{ id: 'pr1' }])
  })

  it("transactions leave out units the caller can't see, but not projects", async () => {
    const prisma = mockPrisma()
    const ofUnit = { id: 't1', transacteeType: 'UNIT', transacteeId: 'u1' }
    const ofProject = { id: 't2', transacteeType: 'PROJECT', transacteeId: 'pr1' }
    mockRelation(prisma.fundingDirective, 'transactions', [ofUnit, ofProject])
    const read = (context = mockContext(prisma)) =>
      run(FundingDirective.transactions, { id: 'f1' }, {}, context)
    await expect(read()).resolves.toEqual([ofUnit, ofProject])
    await expect(read(mockContext(prisma, { access: denyAll() }))).resolves.toEqual([ofProject])
  })
})
