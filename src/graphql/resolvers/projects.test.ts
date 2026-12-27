import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../../auth/authService.ts'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
  type MockPrisma,
} from '../../test/helpers.ts'
import { Project, Workflow, WorkflowStep, projectMutations, projectQueries } from './projects.ts'

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const now = new Date('2027-03-15T15:30:00.000Z')
const noDates = {
  projectedStartDate: null,
  projectedEndDate: null,
  actualStartDate: null,
  actualEndDate: null,
  repeatStartDate: null,
  repeatEvery: null,
  repeatUnit: null,
  repeatWeek: null,
}
const project = { id: 'pr1', buildingId: 'b1', name: 'Roof', slug: 'roof', ...noDates }

const parentLink = (stepId: string, parentId: string, isRequired = true) => ({
  stepId,
  parentId,
  isRequired,
})
const makeStep = (id: string, parents: object[] = [], fields: object = {}) => ({
  id,
  workflowId: 'w1',
  name: id,
  sortOrder: 0,
  ...noDates,
  parents,
  ...fields,
})
const makeWorkflow = (id: string, steps: object[] = [], fields: object = {}) => ({
  id,
  projectId: 'pr1',
  parentId: null as string | null,
  parentRequired: true,
  name: id,
  archivedAt: null,
  ...noDates,
  steps,
  ...fields,
})

/** Project pr1 with these workflows, and the ones it has after the change (the same by default). */
function projectDb(before: object[], after: object[] = before) {
  const prisma = mockPrisma()
  prisma.project.findUnique.mockResolvedValue(project)
  prisma.workflow.findUnique.mockResolvedValue({ projectId: 'pr1' })
  prisma.workflowStep.findUnique.mockResolvedValue({ workflow: { projectId: 'pr1' } })
  prisma.workflow.findMany.mockResolvedValueOnce(before).mockResolvedValue(after)
  return prisma
}

const mutate = (name: keyof typeof projectMutations, args: object, prisma: MockPrisma) =>
  run(projectMutations[name], {}, args, mockContext(prisma))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('project queries', () => {
  it('projects filters by building and by all the given tags', async () => {
    const prisma = mockPrisma()
    await run(
      projectQueries.projects,
      {},
      { buildingId: 'b1', tagIds: ['t1', 't2'] },
      mockContext(prisma),
    )
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: {
        buildingId: 'b1',
        AND: [{ taggings: { some: { tagId: 't1' } } }, { taggings: { some: { tagId: 't2' } } }],
      },
      orderBy: [{ projectedStartDate: 'desc' }, { name: 'asc' }],
    })
  })

  it('project finds one by id or by slug, not both or neither', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    await run(projectQueries.project, {}, { id: 'pr1' }, context)
    expect(prisma.project.findUnique).toHaveBeenLastCalledWith({ where: { id: 'pr1' } })
    await run(projectQueries.project, {}, { slug: 'roof' }, context)
    expect(prisma.project.findUnique).toHaveBeenLastCalledWith({ where: { slug: 'roof' } })
    for (const args of [{}, { id: 'pr1', slug: 'roof' }]) {
      await expectGraphQLError(run(projectQueries.project, {}, args, context), 'BAD_USER_INPUT')
    }
  })

  it('workflow loads its steps and links with it', async () => {
    const prisma = mockPrisma()
    await run(projectQueries.workflow, {}, { id: 'w1' }, mockContext(prisma))
    expect(prisma.workflow.findUnique).toHaveBeenCalledWith({
      where: { id: 'w1' },
      include: { steps: { include: { parents: true } } },
    })
  })
})

describe('project mutations', () => {
  const input = { buildingId: 'b1', slug: 'roof', name: ' Roof ', summary: 'New roof' }

  it('createProject trims the name and leaves the status to the database', async () => {
    const prisma = mockPrisma()
    await mutate('createProject', { input }, prisma)
    expect(prisma.project.create).toHaveBeenCalledWith({
      data: { ...input, name: 'Roof', status: undefined, ...noDates },
    })
  })

  it.each([
    ['a slug with spaces', { slug: 'New Roof' }],
    ['an empty name', { name: ' ' }],
    [
      'a start that is not the last Thursday',
      { schedule: { startDate: day('2027-01-07'), frequency: 'MONTHLY', on: 'LAST_WEEKDAY' } },
    ],
    [
      'a projected end before its start',
      { projectedStartDate: day('2027-02-01'), projectedEndDate: day('2027-01-01') },
    ],
    [
      'an actual end before its start',
      { actualStartDate: day('2027-02-01'), actualEndDate: day('2027-01-01') },
    ],
  ])('createProject rejects %s', async (_case, fields) => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      mutate('createProject', { input: { ...input, ...fields } }, prisma),
      'BAD_USER_INPUT',
    )
    expect(prisma.project.create).not.toHaveBeenCalled()
  })

  it('a schedule is saved as columns, kept when omitted and cleared by null', async () => {
    const schedule = { startDate: day('2027-01-07'), frequency: 'MONTHLY', on: 'SAME_WEEKDAY' }
    const columns = {
      repeatStartDate: day('2027-01-07'),
      repeatEvery: 1,
      repeatUnit: 'MONTH',
      repeatWeek: 1,
    }
    const prisma = mockPrisma()
    await mutate('createProject', { input: { ...input, schedule } }, prisma)
    expect(prisma.project.create).toHaveBeenCalledWith({
      data: { ...input, name: 'Roof', status: undefined, ...noDates, ...columns },
    })
    prisma.project.findUnique.mockResolvedValue({ ...project, ...columns })
    const saved = async (fields: object) => {
      await mutate('updateProject', { id: 'pr1', input: fields }, prisma)
      return (prisma.project.update.mock.lastCall as [{ data: object }])[0].data
    }
    expect(await saved({ name: 'New' })).toMatchObject(columns)
    expect(await saved({ schedule: null })).toMatchObject({ ...noDates })
  })

  it('updateProject changes only what is sent, and checks new dates against the current ones', async () => {
    const prisma = mockPrisma()
    const current = { ...project, projectedStartDate: day('2027-02-01') }
    prisma.project.findUnique.mockResolvedValue(current)
    await mutate('updateProject', { id: 'pr1', input: { status: 'CLOSED' } }, prisma)
    expect(prisma.project.update).toHaveBeenCalledWith({
      where: { id: 'pr1' },
      data: { status: 'CLOSED', ...noDates, projectedStartDate: day('2027-02-01') },
    })
    await expectGraphQLError(
      mutate(
        'updateProject',
        { id: 'pr1', input: { projectedEndDate: day('2027-01-01') } },
        prisma,
      ),
      'BAD_USER_INPUT',
    )
  })

  it.each(['slug', 'name', 'summary', 'status'])(
    'updateProject rejects a null %s',
    async (field) => {
      const prisma = projectDb([])
      await expectGraphQLError(
        mutate('updateProject', { id: 'pr1', input: { [field]: null } }, prisma),
        'BAD_USER_INPUT',
        `${field} cannot be null.`,
      )
    },
  )

  it('updateProject is NOT_FOUND when missing', async () => {
    const prisma = mockPrisma()
    prisma.project.findUnique.mockResolvedValue(null)
    await expectGraphQLError(mutate('updateProject', { id: 'x', input: {} }, prisma), 'NOT_FOUND')
  })

  it.each([
    ['transactions', 1, 0, /has transactions/],
    ['documents', 0, 1, /has documents/],
  ])(
    'deleteProject is a CONFLICT while it has %s',
    async (_case, transactions, documents, message) => {
      const prisma = mockPrisma()
      prisma.transaction.count.mockResolvedValue(transactions)
      prisma.document.count.mockResolvedValue(documents)
      await expectGraphQLError(mutate('deleteProject', { id: 'pr1' }, prisma), 'CONFLICT', message)
      expect(prisma.project.delete).not.toHaveBeenCalled()
    },
  )

  it('deleteProject deletes one without them', async () => {
    const prisma = mockPrisma()
    prisma.transaction.count.mockResolvedValue(0)
    prisma.document.count.mockResolvedValue(0)
    await mutate('deleteProject', { id: 'pr1' }, prisma)
    expect(prisma.project.delete).toHaveBeenCalledWith({ where: { id: 'pr1' } })
  })
})

describe('workflow mutations', () => {
  const w1 = makeWorkflow('w1')
  const w2 = makeWorkflow('w2', [], { parentId: 'w1' })
  const w3 = makeWorkflow('w3', [], { parentId: 'w2' })
  const create = (prisma: MockPrisma, input: object) => {
    prisma.workflow.create.mockResolvedValue({ id: 'new' })
    return mutate('createWorkflow', { input: { projectId: 'pr1', name: 'new', ...input } }, prisma)
  }
  const created = makeWorkflow('new')

  it('locks the project before reading its workflows', async () => {
    const prisma = projectDb([w1], [w1, created])
    await create(prisma, {})
    expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.workflow.findMany.mock.invocationCallOrder[0] ?? 0,
    )
  })

  it('createWorkflow goes last by default', async () => {
    const prisma = projectDb([w2, w1], [w1, w2, created])
    await expect(create(prisma, {})).resolves.toBe(created)
    expect(prisma.workflow.create).toHaveBeenCalledWith({
      data: {
        projectId: 'pr1',
        parentId: 'w2',
        parentRequired: true,
        name: 'new',
        description: undefined,
        ...noDates,
      },
    })
  })

  it.each([
    ['first', null],
    ['in the middle', 'w1'],
  ])('createWorkflow placed %s moves the next one after it', async (_case, parentId) => {
    const prisma = projectDb([w1, w2], [w1, w2, created])
    await create(prisma, { parentId })
    expect(prisma.workflow.updateMany).toHaveBeenCalledWith({
      where: { projectId: 'pr1', parentId, id: { not: 'new' } },
      data: { parentId: 'new' },
    })
  })

  it.each([
    ['a name already used', { name: 'w1' }, 'CONFLICT'],
    ['a parent of another project', { parentId: 'other' }, 'BAD_USER_INPUT'],
    ['an empty name', { name: '' }, 'BAD_USER_INPUT'],
  ])('createWorkflow rejects %s', async (_case, input, code) => {
    const prisma = projectDb([w1])
    await expectGraphQLError(create(prisma, input), code)
    expect(prisma.workflow.create).not.toHaveBeenCalled()
  })

  it('createWorkflow needs an existing project', async () => {
    const prisma = projectDb([])
    prisma.project.findUnique.mockResolvedValue(null)
    await expectGraphQLError(create(prisma, {}), 'BAD_USER_INPUT', 'There is no project')
  })

  it('updateWorkflow can keep its own name but not take another', async () => {
    const prisma = projectDb([w1, w2])
    await mutate('updateWorkflow', { id: 'w1', input: { name: 'w1' } }, prisma)
    expect(prisma.workflow.update).toHaveBeenCalledOnce()
    await expectGraphQLError(
      mutate('updateWorkflow', { id: 'w1', input: { name: 'w2' } }, projectDb([w1, w2])),
      'CONFLICT',
    )
  })

  it('updateWorkflow is a CONFLICT when completed with steps pending', async () => {
    const steps = [makeStep('a')]
    const prisma = projectDb(
      [makeWorkflow('w1', steps)],
      [makeWorkflow('w1', steps, { actualEndDate: now })],
    )
    await expectGraphQLError(
      mutate('updateWorkflow', { id: 'w1', input: { actualEndDate: now } }, prisma),
      'CONFLICT',
      /pending steps: "a"/,
    )
  })

  it('moveWorkflow closes the gap it leaves and opens one where it goes', async () => {
    const prisma = projectDb([w1, w2, w3])
    await mutate('moveWorkflow', { id: 'w2', parentId: null }, prisma)
    expect(prisma.workflow.update.mock.calls).toEqual([
      [{ where: { id: 'w3' }, data: { parentId: 'w1', parentRequired: true } }],
      [{ where: { id: 'w2' }, data: { parentId: null } }],
    ])
    expect(prisma.workflow.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { projectId: 'pr1', parentId: null, id: { not: 'w2' } },
      data: { parentId: 'w2' },
    })
  })

  it.each([
    ['optional', { ...w2, parentRequired: false }, w3, false],
    ['required', w2, { ...w3, parentRequired: false }, false],
    ['the first one', { ...w2, parentId: null, parentRequired: false }, w3, true],
  ])(
    'moveWorkflow leaves the next one required only if both links were: moving %s',
    async (_case, moved, next, parentRequired) => {
      const prisma = projectDb([{ ...w1, parentId: 'w3' }, moved, next])
      await mutate('moveWorkflow', { id: 'w2', parentId: 'w3' }, prisma)
      expect(prisma.workflow.update).toHaveBeenCalledWith({
        where: { id: 'w3' },
        data: { parentId: moved.parentId, parentRequired },
      })
    },
  )

  it('moveWorkflow needs to be told where to', async () => {
    await expectGraphQLError(
      mutate('moveWorkflow', { id: 'w2' }, projectDb([w1, w2])),
      'BAD_USER_INPUT',
      /Give the parentId/,
    )
  })

  it('moveWorkflow does nothing where it already is, and cannot follow itself', async () => {
    const prisma = projectDb([w1, w2])
    await mutate('moveWorkflow', { id: 'w2', parentId: 'w1' }, prisma)
    expect(prisma.workflow.update).not.toHaveBeenCalled()
    await expectGraphQLError(
      mutate('moveWorkflow', { id: 'w2', parentId: 'w2' }, projectDb([w1, w2])),
      'BAD_USER_INPUT',
    )
  })

  it('archiveWorkflow keeps the first date and rejects a future one', async () => {
    const prisma = projectDb([w1])
    await mutate('archiveWorkflow', { id: 'w1' }, prisma)
    expect(prisma.workflow.updateMany).toHaveBeenCalledWith({
      where: { id: 'w1', archivedAt: null },
      data: { archivedAt: now },
    })
    await expectGraphQLError(
      mutate('archiveWorkflow', { id: 'w1', archivedAt: day('2027-03-16') }, prisma),
      'BAD_USER_INPUT',
    )
  })

  it('unarchiveWorkflow clears the date', async () => {
    const prisma = projectDb([w1])
    await mutate('unarchiveWorkflow', { id: 'w1' }, prisma)
    expect(prisma.workflow.update).toHaveBeenCalledWith({
      where: { id: 'w1' },
      data: { archivedAt: null },
    })
  })

  it.each([
    [true, true, true],
    [false, true, false],
    [true, false, false],
  ])(
    'deleteWorkflow joins the next to the one before (required: %s and %s → %s)',
    async (own, next, joined) => {
      const middle = { ...w2, parentRequired: own }
      const prisma = projectDb([w1, middle, { ...w3, parentRequired: next }])
      await expect(mutate('deleteWorkflow', { id: 'w2' }, prisma)).resolves.toBe(middle)
      expect(prisma.workflow.update).toHaveBeenCalledWith({
        where: { id: 'w3' },
        data: { parentId: 'w1', parentRequired: joined },
      })
      expect(prisma.workflow.delete).toHaveBeenCalledWith({ where: { id: 'w2' } })
    },
  )

  it('deleteWorkflow of the last one changes no other', async () => {
    const prisma = projectDb([w1, w2])
    await mutate('deleteWorkflow', { id: 'w2' }, prisma)
    expect(prisma.workflow.update).not.toHaveBeenCalled()
  })

  it.each([
    'updateWorkflow',
    'moveWorkflow',
    'archiveWorkflow',
    'unarchiveWorkflow',
    'deleteWorkflow',
  ] as const)('%s is NOT_FOUND when missing', async (name) => {
    const prisma = projectDb([])
    prisma.workflow.findUnique.mockResolvedValue(null)
    await expectGraphQLError(
      mutate(name, { id: 'x', parentId: null, input: {} }, prisma),
      'NOT_FOUND',
    )
  })
})

describe('step mutations', () => {
  // a → b → c
  const steps = [
    makeStep('a'),
    makeStep('b', [parentLink('b', 'a')]),
    makeStep('c', [parentLink('c', 'b')]),
  ]
  const w1 = makeWorkflow('w1', steps)
  const savedLinks = (prisma: MockPrisma) =>
    (prisma.stepParent.createMany.mock.calls[0]?.[0] as { data: object[] } | undefined)?.data
  const saved = (stepId: string, parentId: string, isRequired = true) => ({
    ...parentLink(stepId, parentId, isRequired),
    workflowId: 'w1',
  })
  const create = (prisma: MockPrisma, input: object) => {
    prisma.workflowStep.create.mockResolvedValue({ id: 'new' })
    return mutate(
      'createWorkflowStep',
      { input: { workflowId: 'w1', name: 'new', ...input } },
      prisma,
    )
  }
  const withNew = [makeWorkflow('w1', [...steps, makeStep('new', [parentLink('new', 'c')])])]

  it('createWorkflowStep after others; links are required unless told otherwise', async () => {
    const prisma = projectDb([w1], withNew)
    await expect(
      create(prisma, { parents: [{ parentId: 'c' }, { parentId: 'b', isRequired: false }] }),
    ).resolves.toMatchObject({ id: 'new', workflow: { id: 'w1' } })
    expect(savedLinks(prisma)).toEqual([
      saved('b', 'a'),
      saved('c', 'b'),
      saved('new', 'c'),
      saved('new', 'b', false),
    ])
  })

  it('createWorkflowStep with no parents becomes the start, before the old one', async () => {
    const prisma = projectDb([w1], withNew)
    await create(prisma, { parents: [] })
    expect(savedLinks(prisma)).toContainEqual(saved('a', 'new'))
  })

  it('createWorkflowStep needs parents unless it is the first step', async () => {
    await expectGraphQLError(create(projectDb([w1]), {}), 'BAD_USER_INPUT', /Give the parents/)
    const empty = projectDb([makeWorkflow('w1')], [makeWorkflow('w1', [makeStep('new')])])
    await create(empty, {})
    expect(savedLinks(empty)).toEqual([])
  })

  it.each([
    ['a name already used', { name: 'a', parents: [{ parentId: 'c' }] }, 'CONFLICT'],
    ['a parent of another workflow', { parents: [{ parentId: 'x' }] }, 'BAD_USER_INPUT'],
  ])('createWorkflowStep rejects %s', async (_case, input, code) => {
    const prisma = projectDb([w1])
    await expectGraphQLError(create(prisma, input), code)
    expect(prisma.stepParent.createMany).not.toHaveBeenCalled()
  })

  it('createWorkflowStep needs an existing workflow', async () => {
    const prisma = projectDb([])
    prisma.workflow.findUnique.mockResolvedValue(null)
    await expectGraphQLError(create(prisma, {}), 'BAD_USER_INPUT', 'There is no workflow')
  })

  it('updateWorkflowStep leaves the links alone unless parents are sent', async () => {
    const prisma = projectDb([w1])
    await mutate('updateWorkflowStep', { id: 'c', input: { sortOrder: 2 } }, prisma)
    expect(prisma.workflowStep.update).toHaveBeenCalledWith({
      where: { id: 'c' },
      data: { name: 'c', sortOrder: 2, ...noDates },
    })
    expect(prisma.stepParent.deleteMany).not.toHaveBeenCalled()
  })

  it("updateWorkflowStep replaces the step's parents", async () => {
    const prisma = projectDb([w1])
    await mutate('updateWorkflowStep', { id: 'c', input: { parents: [{ parentId: 'a' }] } }, prisma)
    expect(savedLinks(prisma)).toEqual([saved('b', 'a'), saved('c', 'a')])
  })

  it.each([
    ['a circle', { id: 'a', input: { parents: [{ parentId: 'c' }] } }, /circle/],
    ['a second start', { id: 'c', input: { parents: [] } }, /only one starting step/],
    ['a null sortOrder', { id: 'c', input: { sortOrder: null } }, /cannot be null/],
  ])('updateWorkflowStep rejects %s', async (_case, args, message) => {
    const prisma = projectDb([w1])
    await expectGraphQLError(mutate('updateWorkflowStep', args, prisma), 'BAD_USER_INPUT', message)
    expect(prisma.stepParent.createMany).not.toHaveBeenCalled()
  })

  it('updateWorkflowStep is a CONFLICT when done before a required step', async () => {
    const after = [makeStep('a'), makeStep('b', [parentLink('b', 'a')], { actualEndDate: now })]
    const prisma = projectDb([w1], [makeWorkflow('w1', after)])
    await expectGraphQLError(
      mutate('updateWorkflowStep', { id: 'b', input: { actualEndDate: now } }, prisma),
      'CONFLICT',
      /"b" can't be done/,
    )
  })

  it('deleteWorkflowStep joins the steps around it', async () => {
    const prisma = projectDb([w1])
    await expect(mutate('deleteWorkflowStep', { id: 'b' }, prisma)).resolves.toMatchObject({
      id: 'b',
    })
    expect(prisma.workflowStep.delete).toHaveBeenCalledWith({ where: { id: 'b' } })
    expect(savedLinks(prisma)).toEqual([saved('c', 'a')])
  })

  it('deleteWorkflowStep is a CONFLICT when it would leave two starts', async () => {
    const forked = [
      makeStep('a'),
      makeStep('b', [parentLink('b', 'a')]),
      makeStep('c', [parentLink('c', 'a')]),
    ]
    const prisma = projectDb([makeWorkflow('w1', forked)])
    await expectGraphQLError(
      mutate('deleteWorkflowStep', { id: 'a' }, prisma),
      'CONFLICT',
      /several starting steps/,
    )
    expect(prisma.workflowStep.delete).not.toHaveBeenCalled()
  })

  it('setWorkflowStepLinks replaces every link', async () => {
    const prisma = projectDb([w1])
    const links = [
      { stepId: 'b', parentId: 'a' },
      { stepId: 'c', parentId: 'a', isRequired: false },
    ]
    await mutate('setWorkflowStepLinks', { workflowId: 'w1', links }, prisma)
    expect(prisma.stepParent.deleteMany).toHaveBeenCalledWith({ where: { workflowId: 'w1' } })
    expect(savedLinks(prisma)).toEqual([saved('b', 'a'), saved('c', 'a', false)])
  })

  it.each(['updateWorkflowStep', 'deleteWorkflowStep'] as const)(
    '%s is NOT_FOUND when missing',
    async (name) => {
      const prisma = projectDb([w1])
      prisma.workflowStep.findUnique.mockResolvedValue(null)
      await expectGraphQLError(mutate(name, { id: 'x', input: {} }, prisma), 'NOT_FOUND')
    },
  )
})

describe('Project fields', () => {
  const active = makeWorkflow('w1', [makeStep('a', [], { actualEndDate: now }), makeStep('b')])
  const archived = makeWorkflow('w2', [makeStep('c')], { parentId: 'w1', archivedAt: now })
  const withWorkflows = () => {
    const prisma = mockPrisma()
    mockRelation(prisma.project, 'workflows', [archived, active])
    return mockContext(prisma)
  }

  it.each([
    ['ACTIVE', [active]],
    ['ARCHIVED', [archived]],
    ['ALL', [active, archived]],
  ])('workflows(%s) come in order', async (filterByStatus, expected) => {
    await expect(
      run(Project.workflows, project, { filterByStatus }, withWorkflows()),
    ).resolves.toEqual(expected)
  })

  it('percentComplete leaves out archived workflows', async () => {
    await expect(run(Project.percentComplete, project, {}, withWorkflows())).resolves.toBe(50)
  })

  it('is empty when the project is gone', async () => {
    const prisma = mockPrisma()
    mockRelation(prisma.project, 'workflows', null)
    await expect(
      run(Project.workflows, project, { filterByStatus: 'ALL' }, mockContext(prisma)),
    ).resolves.toEqual([])
  })

  it.each([
    [null, true],
    [day('2027-06-30'), false],
  ])('isOngoing with projectedEndDate %s is %s', async (projectedEndDate, expected) => {
    const parent = { ...project, projectedEndDate }
    await expect(run(Project.isOngoing, parent, {}, mockContext(mockPrisma()))).resolves.toBe(
      expected,
    )
  })

  it('transactions can be only the charges or only the payments', async () => {
    const charge = { id: 't1', kind: 'CHARGE', group: { year: 2027 } }
    const payment = { id: 't2', kind: 'PAYMENT', group: { year: 2027 } }
    const context = mockContext(mockPrisma(), {
      transactionsByTransactee: vi.fn().mockResolvedValue([payment, charge]),
    })
    const list = (args: object) => run(Project.transactions, project, args, context)
    await expect(list({})).resolves.toEqual([payment, charge])
    await expect(list({ kind: 'CHARGE' })).resolves.toEqual([charge])
    await expect(list({ kind: 'PAYMENT', year: 2026 })).resolves.toEqual([])
  })

  it('balanceCents is what is still owed', async () => {
    const totals = { ...project, chargedCents: 9000, paidCents: 4000 }
    await expect(run(Project.balanceCents, totals, {}, mockContext(mockPrisma()))).resolves.toBe(
      5000,
    )
  })

  it('transactions, notes, documents and assignments come from the batch loaders', async () => {
    const t26 = { id: 't1', group: { year: 2026 } }
    const t27 = { id: 't2', group: { year: 2027 } }
    const ended = { id: 'x1', endDate: day('2027-03-14') }
    const running = { id: 'x2', endDate: day('2027-03-15') }
    const note = { id: 'n1' }
    const file = { id: 'd1', archivedAt: null }
    const context = mockContext(mockPrisma(), {
      transactionsByTransactee: vi.fn().mockResolvedValue([t27, t26]),
      notesByRecord: vi.fn().mockResolvedValue([note]),
      documentsByResource: vi.fn().mockResolvedValue([file]),
      assignmentsByProject: vi.fn().mockResolvedValue([ended, running]),
    })
    const read = (field: keyof typeof Project, args: object = {}) =>
      run(Project[field], project, args, context)
    await expect(read('transactions')).resolves.toEqual([t27, t26])
    await expect(read('transactions', { year: 2026 })).resolves.toEqual([t26])
    await expect(read('notes')).resolves.toEqual([])
    await expect(read('documents', { filterByStatus: 'ACTIVE' })).resolves.toEqual([file])
    await expect(read('vendorAssignments', { current: true })).resolves.toEqual([running])
    await expect(read('vendorAssignments', { current: false })).resolves.toEqual([ended, running])
    expect(context.transactionsByTransactee).toHaveBeenCalledWith('PROJECT', 'pr1')
    expect(context.notesByRecord).not.toHaveBeenCalled()
    expect(context.documentsByResource).toHaveBeenCalledWith('PROJECT', 'pr1')
  })

  it('notes are for admins: empty for everyone else, without a query', async () => {
    const note = { id: 'n1' }
    const user = { id: 'u1', name: 'Ana', email: 'ana@example.com', isAdmin: false, personId: 'p1' }
    const read = (currentUser: AuthUser | null) => {
      const notesByRecord = vi.fn().mockResolvedValue([note])
      const context = mockContext(mockPrisma(), { notesByRecord, currentUser })
      return { notesByRecord, notes: run(Project.notes, project, {}, context) }
    }
    for (const reader of [user, { ...user, readsEverything: true, signInLinkId: 'l1' }, null]) {
      const { notesByRecord, notes } = read(reader)
      await expect(notes).resolves.toEqual([])
      expect(notesByRecord).not.toHaveBeenCalled()
    }
    const { notesByRecord, notes } = read({ ...user, isAdmin: true })
    await expect(notes).resolves.toEqual([note])
    expect(notesByRecord).toHaveBeenCalledWith('PROJECT', 'pr1')
  })

  it('fundingDirectives and tags unwrap their links', async () => {
    const prisma = mockPrisma()
    mockRelation(prisma.project, 'funding', [{ fundingDirective: { id: 'f1' } }])
    await expect(run(Project.fundingDirectives, project, {}, mockContext(prisma))).resolves.toEqual(
      [{ id: 'f1' }],
    )
    mockRelation(prisma.project, 'taggings', [{ tag: { id: 'g1' } }])
    await expect(run(Project.tags, project, {}, mockContext(prisma))).resolves.toEqual([
      { id: 'g1' },
    ])
  })

  it('building loads its building', async () => {
    const prisma = mockPrisma()
    await run(Project.building, project, {}, mockContext(prisma))
    expect(prisma.building.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'b1' } })
  })
})

describe('Project.currentWorkflow and currentSteps', () => {
  interface Setup {
    done?: string[]
    /** Workflows that don't require the one before them. */
    optional?: string[]
    archived?: string[]
  }
  const planning = ['inspect', 'approve']
  const construction = ['permit', 'order', 'remove', 'install']

  /**
   * planning: inspect → approve
   * construction: permit → order (optional) and remove (required) → install (requires both)
   * closeout: final
   */
  function roof({ done = [], optional = [], archived = [] }: Setup) {
    const steps = (...items: [id: string, ...parents: object[]][]) =>
      items.map(([id, ...parents]) =>
        makeStep(id, parents, { actualEndDate: done.includes(id) ? now : null }),
      )
    const workflow = (id: string, parentId: string | null, items: object[]) =>
      makeWorkflow(id, items, {
        parentId,
        parentRequired: !optional.includes(id),
        archivedAt: archived.includes(id) ? now : null,
      })
    // Not in order: the database doesn't promise one.
    return [
      workflow('closeout', 'construction', steps(['final'])),
      workflow(
        'construction',
        'planning',
        steps(
          ['install', parentLink('install', 'order'), parentLink('install', 'remove')],
          ['remove', parentLink('remove', 'permit')],
          ['order', parentLink('order', 'permit', false)],
          ['permit'],
        ),
      ),
      workflow('planning', null, steps(['approve', parentLink('approve', 'inspect')], ['inspect'])),
    ]
  }

  async function current(workflows: object[]) {
    const prisma = mockPrisma()
    const load = mockRelation(prisma.project, 'workflows', workflows)
    const context = mockContext(prisma)
    const workflow = (await run(Project.currentWorkflow, project, {}, context)) as {
      id: string
    } | null
    const steps = (await run(Project.currentSteps, project, {}, context)) as {
      id: string
      workflow: { id: string }
    }[]
    return {
      load,
      workflow: workflow?.id ?? null,
      steps: steps.map((step) => `${step.workflow.id}: ${step.id}`),
    }
  }

  it.each<[name: string, setup: Setup, workflow: string | null, steps: string[]]>([
    ['nothing done', {}, 'planning', ['planning: inspect']],
    ['a workflow half done', { done: ['inspect'] }, 'planning', ['planning: approve']],
    [
      'an optional parent step does not hold back the next one',
      { done: planning },
      'construction',
      ['construction: permit', 'construction: order'],
    ],
    [
      'side by side steps',
      { done: [...planning, 'permit'] },
      'construction',
      ['construction: order', 'construction: remove'],
    ],
    [
      'a step waits for all its required parents',
      { done: [...planning, 'permit', 'order'] },
      'construction',
      ['construction: remove'],
    ],
    [
      'both required parents done',
      { done: [...planning, 'permit', 'order', 'remove'] },
      'construction',
      ['construction: install'],
    ],
    [
      'the last workflow',
      { done: [...planning, ...construction] },
      'closeout',
      ['closeout: final'],
    ],
    ['everything done', { done: [...planning, ...construction, 'final'] }, null, []],
    [
      'a workflow that does not require the one before runs in parallel',
      { optional: ['construction'] },
      'planning',
      ['planning: inspect', 'construction: permit', 'construction: order'],
    ],
    [
      'only the workflow directly before counts',
      { done: construction },
      'planning',
      ['planning: inspect', 'closeout: final'],
    ],
    [
      'none requires the one before',
      { optional: ['construction', 'closeout'] },
      'planning',
      ['planning: inspect', 'construction: permit', 'construction: order', 'closeout: final'],
    ],
    [
      'an archived workflow is skipped and holds nothing back',
      { archived: ['planning'] },
      'construction',
      ['construction: permit', 'construction: order'],
    ],
    [
      'an archived workflow passes on what it requires',
      { archived: ['construction'] },
      'planning',
      ['planning: inspect'],
    ],
    ['all archived', { archived: ['planning', 'construction', 'closeout'] }, null, []],
  ])('%s', async (_name, setup, workflow, steps) => {
    expect(await current(roof(setup))).toMatchObject({ workflow, steps })
  })

  it('a project without workflows has none', async () => {
    expect(await current([])).toMatchObject({ workflow: null, steps: [] })
  })

  it('a workflow without steps holds back the next one until it is completed', async () => {
    const next = makeWorkflow('w2', [makeStep('a')], { parentId: 'w1' })
    expect(await current([makeWorkflow('w1'), next])).toMatchObject({ workflow: 'w1', steps: [] })
    const completed = makeWorkflow('w1', [], { actualEndDate: now })
    expect(await current([completed, next])).toMatchObject({
      workflow: 'w2',
      steps: ['w2: a'],
    })
  })

  it('loads the steps and links with the workflows', async () => {
    const { load } = await current(roof({}))
    expect(load).toHaveBeenCalledWith({ include: { steps: { include: { parents: true } } } })
  })
})

describe('Workflow and WorkflowStep fields', () => {
  const graph = makeWorkflow('w1', [
    makeStep('c', [parentLink('c', 'b'), parentLink('c', 'a', false)]),
    makeStep('b', [parentLink('b', 'a')]),
    makeStep('a', [], { actualEndDate: now }),
  ])
  const assignments = [
    { id: 'x1', workflowId: null, stepId: null, endDate: null },
    { id: 'x2', workflowId: 'w1', stepId: null, endDate: null },
    { id: 'x3', workflowId: 'w1', stepId: 'c', endDate: null },
  ]
  const context = () =>
    mockContext(mockPrisma(), { assignmentsByProject: vi.fn().mockResolvedValue(assignments) })
  const names = (items: unknown) => (items as { name: string }[]).map(({ name }) => name)
  const stepOf = (id: string) => ({
    ...(graph.steps as { id: string }[]).find((step) => step.id === id),
    workflow: graph,
  })

  it('steps come in order, and currentSteps are the ones that can be done now', async () => {
    expect(names(await run(Workflow.steps, graph, {}, context()))).toEqual(['a', 'b', 'c'])
    expect(names(await run(Workflow.currentSteps, graph, {}, context()))).toEqual(['b'])
    await expect(run(Workflow.percentComplete, graph, {}, context())).resolves.toBe(33)
    await expect(run(Workflow.isCompleted, graph, {}, context())).resolves.toBe(false)
  })

  it('parent and project load the linked records', async () => {
    const prisma = mockPrisma()
    await expect(run(Workflow.parent, graph, {}, mockContext(prisma))).resolves.toBeNull()
    await run(Workflow.parent, { ...graph, parentId: 'w0' }, {}, mockContext(prisma))
    expect(prisma.workflow.findUnique).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'w0' },
      include: { steps: { include: { parents: true } } },
    })
    await run(Workflow.project, graph, {}, mockContext(prisma))
    expect(prisma.project.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'pr1' } })
  })

  it("vendorAssignments are the workflow's with its steps', or the step's own", async () => {
    await expect(
      run(Workflow.vendorAssignments, graph, { current: true }, context()),
    ).resolves.toEqual([assignments[1], assignments[2]])
    await expect(
      run(WorkflowStep.vendorAssignments, stepOf('c'), { current: true }, context()),
    ).resolves.toEqual([assignments[2]])
  })

  it('a step is not ready while its workflow waits for another', async () => {
    const isReady = async (workflow: object, before: object[]) => {
      const prisma = mockPrisma()
      const load = mockRelation(prisma.project, 'workflows', [...before, workflow])
      const step = { ...makeStep('b'), workflow }
      const ready = await run(WorkflowStep.isReady, step, {}, mockContext(prisma))
      return { ready, queries: load.mock.calls.length }
    }
    const next = makeWorkflow('w2', [makeStep('b')], { parentId: 'w1' })
    const pending = makeWorkflow('w1', [makeStep('a')])
    const finished = makeWorkflow('w1', [makeStep('a', [], { actualEndDate: now })])
    expect(await isReady(next, [pending])).toEqual({ ready: false, queries: 1 })
    expect(await isReady(next, [finished])).toEqual({ ready: true, queries: 1 })
    const optional = { ...next, parentRequired: false }
    expect(await isReady(optional, [pending])).toEqual({ ready: true, queries: 0 })
  })

  it('a step knows its state, what it waits for, and its neighbors', async () => {
    const read = (field: keyof typeof WorkflowStep, id: string) =>
      run(WorkflowStep[field], stepOf(id), {}, context())
    await expect(read('isDone', 'a')).resolves.toBe(true)
    await expect(read('isReady', 'b')).resolves.toBe(true)
    await expect(read('isReady', 'c')).resolves.toBe(false)
    expect(names(await read('waitingOn', 'c'))).toEqual(['b'])
    await expect(read('parents', 'c')).resolves.toMatchObject([
      { isRequired: false, step: { id: 'a', workflow: { id: 'w1' } } },
      { isRequired: true, step: { id: 'b' } },
    ])
    await expect(read('children', 'a')).resolves.toMatchObject([
      { isRequired: true, step: { id: 'b', workflow: { id: 'w1' } } },
      { isRequired: false, step: { id: 'c' } },
    ])
  })
})
