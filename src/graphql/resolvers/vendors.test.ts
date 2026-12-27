import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
  type MockPrisma,
} from '../../test/helpers.ts'
import {
  Vendor,
  VendorAssignment,
  VendorCredential,
  vendorMutations,
  vendorQueries,
} from './vendors.ts'

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const now = new Date('2027-03-15T15:30:00.000Z')
const vendor = { id: 'v1', name: 'Best Roofing', archivedAt: null }
const mutate = (name: keyof typeof vendorMutations, args: object, prisma: MockPrisma) =>
  run(vendorMutations[name], {}, args, mockContext(prisma))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('vendor queries', () => {
  it.each([
    ['ACTIVE', { archivedAt: null }],
    ['ARCHIVED', { archivedAt: { not: null } }],
    ['ALL', {}],
  ])('vendors lists %s ones by name, filtered by tag', async (filterByStatus, where) => {
    const prisma = mockPrisma()
    await run(vendorQueries.vendors, {}, { filterByStatus, tagIds: ['t1'] }, mockContext(prisma))
    expect(prisma.vendor.findMany).toHaveBeenCalledWith({
      where: { ...where, AND: [{ taggings: { some: { tagId: 't1' } } }] },
      orderBy: { name: 'asc' },
    })
  })

  it('vendor finds one by id', async () => {
    const prisma = mockPrisma()
    await run(vendorQueries.vendor, {}, { id: 'v1' }, mockContext(prisma))
    expect(prisma.vendor.findUnique).toHaveBeenCalledWith({ where: { id: 'v1' } })
  })
})

describe('vendor mutations', () => {
  it('createVendor and updateVendor trim the name', async () => {
    const prisma = mockPrisma()
    await mutate('createVendor', { input: { name: ' Best ' } }, prisma)
    expect(prisma.vendor.create).toHaveBeenCalledWith({ data: { name: 'Best' } })
    await mutate('updateVendor', { id: 'v1', input: { name: ' New ' } }, prisma)
    await mutate('updateVendor', { id: 'v1', input: { phone: null } }, prisma)
    expect(prisma.vendor.update.mock.calls).toEqual([
      [{ where: { id: 'v1' }, data: { name: 'New' } }],
      [{ where: { id: 'v1' }, data: { phone: null, name: undefined } }],
    ])
  })

  it.each([
    ['createVendor', { input: { name: ' ' } }],
    ['updateVendor', { id: 'v1', input: { name: null } }],
    ['archiveVendor', { id: 'v1', archivedAt: day('2027-03-16') }],
  ] as const)('%s rejects %j', async (name, args) => {
    await expectGraphQLError((async () => mutate(name, args, mockPrisma()))(), 'BAD_USER_INPUT')
  })

  it('archiveVendor keeps the first date; unarchiveVendor clears it', async () => {
    const prisma = mockPrisma()
    prisma.vendor.findUnique.mockResolvedValueOnce(vendor)
    await mutate('archiveVendor', { id: 'v1' }, prisma)
    expect(prisma.vendor.update).toHaveBeenLastCalledWith({
      where: { id: 'v1' },
      data: { archivedAt: now },
    })
    const archived = { ...vendor, archivedAt: day('2027-01-01') }
    prisma.vendor.findUnique.mockResolvedValueOnce(archived)
    await expect(mutate('archiveVendor', { id: 'v1' }, prisma)).resolves.toBe(archived)
    await mutate('unarchiveVendor', { id: 'v1' }, prisma)
    expect(prisma.vendor.update).toHaveBeenLastCalledWith({
      where: { id: 'v1' },
      data: { archivedAt: null },
    })
    prisma.vendor.findUnique.mockResolvedValueOnce(null)
    await expectGraphQLError(mutate('archiveVendor', { id: 'x' }, prisma), 'NOT_FOUND')
  })

  it.each([
    ['assignments', 1, 0, 0, /assigned to projects/],
    ['transactions', 0, 1, 0, /has transactions/],
    ['documents', 0, 0, 1, /has documents/],
  ])('deleteVendor is a CONFLICT while it has %s', async (_case, a, t, d, message) => {
    const prisma = mockPrisma()
    prisma.vendorAssignment.count.mockResolvedValue(a)
    prisma.transaction.count.mockResolvedValue(t)
    prisma.document.count.mockResolvedValue(d)
    await expectGraphQLError(mutate('deleteVendor', { id: 'v1' }, prisma), 'CONFLICT', message)
    expect(prisma.vendor.delete).not.toHaveBeenCalled()
  })

  it('deleteVendor deletes one without them', async () => {
    const prisma = mockPrisma()
    prisma.vendorAssignment.count.mockResolvedValue(0)
    prisma.transaction.count.mockResolvedValue(0)
    prisma.document.count.mockResolvedValue(0)
    await mutate('deleteVendor', { id: 'v1' }, prisma)
    expect(prisma.vendor.delete).toHaveBeenCalledWith({ where: { id: 'v1' } })
  })
})

describe('credential mutations', () => {
  const input = { vendorId: 'v1', type: 'INSURANCE', name: 'Liability' }

  it('addVendorCredential stores coverage too large for an int', async () => {
    const prisma = mockPrisma()
    prisma.vendor.findUnique.mockResolvedValue(vendor)
    await mutate(
      'addVendorCredential',
      { input: { ...input, coverageCents: '5000000000' } },
      prisma,
    )
    expect(prisma.vendorCredential.create).toHaveBeenCalledWith({
      data: { ...input, coverageCents: 5000000000n },
    })
  })

  it.each([
    ['a negative coverage', { coverageCents: '-5' }],
    ['a coverage that is not a number', { coverageCents: '1.5' }],
    ['an empty name', { name: '' }],
    [
      'an expiry before the issue',
      { issuedDate: day('2027-02-01'), expiresDate: day('2027-01-01') },
    ],
    ['an unknown vendor', { vendorId: 'x' }],
  ])('addVendorCredential rejects %s', async (_case, fields) => {
    const prisma = mockPrisma()
    prisma.vendor.findUnique.mockResolvedValue('vendorId' in fields ? null : vendor)
    await expectGraphQLError(
      mutate('addVendorCredential', { input: { ...input, ...fields } }, prisma),
      'BAD_USER_INPUT',
    )
    expect(prisma.vendorCredential.create).not.toHaveBeenCalled()
  })

  it('updateVendorCredential checks a new date against the current one', async () => {
    const prisma = mockPrisma()
    const current = { id: 'c1', issuedDate: null, expiresDate: day('2027-01-01') }
    prisma.vendorCredential.findUnique.mockResolvedValue(current)
    await expectGraphQLError(
      mutate(
        'updateVendorCredential',
        { id: 'c1', input: { issuedDate: day('2027-02-01') } },
        prisma,
      ),
      'BAD_USER_INPUT',
    )
    await mutate('updateVendorCredential', { id: 'c1', input: { name: 'New' } }, prisma)
    expect(prisma.vendorCredential.update).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'c1' },
      data: { name: 'New', issuedDate: null, expiresDate: day('2027-01-01') },
    })
  })

  it('updateVendorCredential is NOT_FOUND when missing; removeVendorCredential deletes', async () => {
    const prisma = mockPrisma()
    prisma.vendorCredential.findUnique.mockResolvedValue(null)
    await expectGraphQLError(
      mutate('updateVendorCredential', { id: 'x', input: {} }, prisma),
      'NOT_FOUND',
    )
    await mutate('removeVendorCredential', { id: 'c1' }, prisma)
    expect(prisma.vendorCredential.delete).toHaveBeenCalledWith({ where: { id: 'c1' } })
  })
})

describe('assignVendor', () => {
  interface State {
    other?: object | null
    found?: object | null
  }
  function assignDb({ other = null, found = vendor }: State = {}) {
    const prisma = mockPrisma()
    prisma.vendor.findUnique.mockResolvedValue(found)
    prisma.project.findUnique.mockResolvedValue({ id: 'pr1' })
    prisma.workflow.findUnique.mockResolvedValue({ projectId: 'pr1' })
    prisma.workflowStep.findUnique.mockResolvedValue({ workflow: { id: 'w1', projectId: 'pr1' } })
    prisma.vendorAssignment.findFirst.mockResolvedValue(other)
    return prisma
  }
  const assign = (prisma: MockPrisma, fields: object) =>
    mutate('assignVendor', { input: { vendorId: 'v1', role: 'Roofer', ...fields } }, prisma)

  it.each([
    ['a project', { projectId: 'pr1' }, { projectId: 'pr1', workflowId: null, stepId: null }],
    ['a workflow', { workflowId: 'w1' }, { projectId: 'pr1', workflowId: 'w1', stepId: null }],
    ['a step', { stepId: 's1' }, { projectId: 'pr1', workflowId: 'w1', stepId: 's1' }],
  ])('to %s fills in the levels above it', async (_case, place, saved) => {
    const prisma = assignDb()
    await assign(prisma, place)
    expect(prisma.vendorAssignment.create).toHaveBeenCalledWith({
      data: { ...saved, vendorId: 'v1', role: 'Roofer', startDate: null, endDate: null },
    })
  })

  it('looks for the same vendor in the same place on overlapping dates', async () => {
    const prisma = assignDb({ other: { role: 'Inspector' } })
    const dates = { startDate: day('2027-01-01'), endDate: day('2027-02-01') }
    await expectGraphQLError(
      assign(prisma, { projectId: 'pr1', ...dates }),
      'CONFLICT',
      /"Inspector"/,
    )
    expect(prisma.vendorAssignment.findFirst).toHaveBeenCalledWith({
      where: {
        id: undefined,
        vendorId: 'v1',
        projectId: 'pr1',
        workflowId: null,
        stepId: null,
        AND: [
          { OR: [{ startDate: null }, { startDate: { lte: dates.endDate } }] },
          { OR: [{ endDate: null }, { endDate: { gte: dates.startDate } }] },
        ],
      },
    })
    expect(prisma.vendorAssignment.create).not.toHaveBeenCalled()
  })

  it.each([
    ['no place', {}, {}],
    ['two places', { projectId: 'pr1', stepId: 's1' }, {}],
    ['an empty role', { projectId: 'pr1', role: ' ' }, {}],
    [
      'an end before its start',
      { projectId: 'pr1', startDate: day('2027-02-01'), endDate: day('2027-01-01') },
      {},
    ],
    ['an unknown vendor', { projectId: 'pr1' }, { found: null }],
    ['an archived vendor', { projectId: 'pr1' }, { found: { ...vendor, archivedAt: now } }],
  ])('rejects %s', async (_case, fields, state) => {
    const prisma = assignDb(state)
    await expectGraphQLError(assign(prisma, fields), 'BAD_USER_INPUT')
    expect(prisma.vendorAssignment.create).not.toHaveBeenCalled()
  })

  it.each([
    ['project', { projectId: 'x' }],
    ['workflow', { workflowId: 'x' }],
    ['workflowStep', { stepId: 'x' }],
  ] as const)('rejects an unknown %s', async (model, place) => {
    const prisma = assignDb()
    prisma[model].findUnique.mockResolvedValue(null)
    await expectGraphQLError(assign(prisma, place), 'BAD_USER_INPUT', 'There is no')
  })
})

describe('updateVendorAssignment and removeVendorAssignment', () => {
  const current = {
    id: 'a1',
    vendorId: 'v1',
    projectId: 'pr1',
    workflowId: null,
    stepId: null,
    startDate: day('2027-01-01'),
    endDate: null,
  }

  it('keeps the dates not sent, and ignores itself when looking for overlaps', async () => {
    const prisma = mockPrisma()
    prisma.vendorAssignment.findUnique.mockResolvedValue(current)
    prisma.vendorAssignment.findFirst.mockResolvedValue(null)
    await mutate(
      'updateVendorAssignment',
      { id: 'a1', input: { endDate: day('2027-02-01') } },
      prisma,
    )
    expect(prisma.vendorAssignment.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: { not: 'a1' } }) as object,
    })
    expect(prisma.vendorAssignment.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { role: undefined, startDate: day('2027-01-01'), endDate: day('2027-02-01') },
    })
  })

  it.each([
    ['an end before the current start', current, { endDate: day('2026-12-01') }, 'BAD_USER_INPUT'],
    ['a null role', current, { role: null }, 'BAD_USER_INPUT'],
    ['a missing assignment', null, {}, 'NOT_FOUND'],
  ])('rejects %s', async (_case, found, input, code) => {
    const prisma = mockPrisma()
    prisma.vendorAssignment.findUnique.mockResolvedValue(found)
    await expectGraphQLError(mutate('updateVendorAssignment', { id: 'a1', input }, prisma), code)
    expect(prisma.vendorAssignment.update).not.toHaveBeenCalled()
  })

  it('removes by id', async () => {
    const prisma = mockPrisma()
    await mutate('removeVendorAssignment', { id: 'a1' }, prisma)
    expect(prisma.vendorAssignment.delete).toHaveBeenCalledWith({ where: { id: 'a1' } })
  })
})

describe('Vendor and VendorCredential fields', () => {
  it('assignments can leave out ended ones; today still counts', async () => {
    const prisma = mockPrisma()
    const ended = { id: 'a1', endDate: day('2027-03-14') }
    const running = { id: 'a2', endDate: day('2027-03-15') }
    mockRelation(prisma.vendor, 'assignments', [running, ended])
    const read = (current: boolean) =>
      run(Vendor.assignments, vendor, { current }, mockContext(prisma))
    await expect(read(true)).resolves.toEqual([running])
    await expect(read(false)).resolves.toEqual([running, ended])
  })

  it('credentials filter by type, and transactions by year', async () => {
    const prisma = mockPrisma()
    const credentials = mockRelation(prisma.vendor, 'credentials', [])
    await run(Vendor.credentials, vendor, { type: 'LICENSE' }, mockContext(prisma))
    expect(credentials).toHaveBeenCalledWith({
      where: { type: 'LICENSE' },
      orderBy: [{ expiresDate: { sort: 'asc', nulls: 'last' } }, { name: 'asc' }],
    })
    const transactions = mockRelation(prisma.vendor, 'transactions', null)
    await expect(
      run(Vendor.transactions, vendor, { year: 2027 }, mockContext(prisma)),
    ).resolves.toEqual([])
    expect(transactions).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { group: { year: 2027 } },
        include: { group: { include: { reversedBy: { select: { id: true } } } } },
      }),
    )
  })

  it('documents hide archived ones by default', async () => {
    const active = { id: 'd1', archivedAt: null }
    const documentsByResource = vi.fn().mockResolvedValue([active, { id: 'd2', archivedAt: now }])
    const context = mockContext(mockPrisma(), { documentsByResource })
    await expect(
      run(Vendor.documents, vendor, { filterByStatus: 'ACTIVE' }, context),
    ).resolves.toEqual([active])
    expect(documentsByResource).toHaveBeenCalledWith('VENDOR', 'v1')
  })

  it.each([
    [null, false],
    ['2027-03-14', true],
    ['2027-03-15', false],
  ])('a credential that expires %s: expired is %s', async (date, expected) => {
    const credential = { expiresDate: date && day(date) }
    await expect(
      run(VendorCredential.isExpired, credential, {}, mockContext(mockPrisma())),
    ).resolves.toBe(expected)
  })

  it('coverageCents is text, since it can be too large for an Int', async () => {
    const read = (coverageCents: bigint | null) =>
      run(VendorCredential.coverageCents, { coverageCents }, {}, mockContext(mockPrisma()))
    await expect(read(5000000000n)).resolves.toBe('5000000000')
    await expect(read(null)).resolves.toBeNull()
  })
})

describe('VendorAssignment fields', () => {
  const assignment = { id: 'a1', vendorId: 'v1', projectId: 'pr1', workflowId: null, stepId: null }
  const steps = [{ id: 's1', name: 'Permit' }]

  it('vendor comes with it when loaded, and is looked up otherwise', async () => {
    const prisma = mockPrisma()
    await expect(
      run(VendorAssignment.vendor, { ...assignment, vendor }, {}, mockContext(prisma)),
    ).resolves.toBe(vendor)
    expect(prisma.vendor.findUniqueOrThrow).not.toHaveBeenCalled()
    await run(VendorAssignment.vendor, assignment, {}, mockContext(prisma))
    expect(prisma.vendor.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'v1' } })
  })

  it('project, workflow and step are its place; the lower levels can be null', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    await run(VendorAssignment.project, assignment, {}, context)
    expect(prisma.project.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'pr1' } })
    await expect(run(VendorAssignment.workflow, assignment, {}, context)).resolves.toBeNull()
    await expect(run(VendorAssignment.step, assignment, {}, context)).resolves.toBeNull()

    const workflow = { id: 'w1', steps }
    prisma.workflow.findUniqueOrThrow.mockResolvedValue(workflow)
    const onStep = { ...assignment, workflowId: 'w1', stepId: 's1' }
    await expect(run(VendorAssignment.workflow, onStep, {}, context)).resolves.toBe(workflow)
    await expect(run(VendorAssignment.step, onStep, {}, context)).resolves.toEqual({
      ...steps[0],
      workflow,
    })
  })
})
