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
  Committee,
  CommitteeMember,
  committeeMutations,
  committeeQueries,
  currentCommittee,
  dayWithin,
  personCommitteeFields,
} from './committees.ts'

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const board = {
  id: 'c-board',
  buildingId: 'b1',
  type: 'BOARD',
  name: 'Board of Directors',
  description: '',
  startDate: day('2027-01-01'),
  endDate: null,
  maxMembers: 12,
}
const disciplinary = { ...board, id: 'c-dis', type: 'DISCIPLINARY', maxMembers: 3 }
const president = {
  id: 'r-pres',
  code: 'BOARD_PRESIDENT',
  name: 'President',
  committeeType: 'BOARD',
  maxHolders: 1,
}
const associate = { ...president, id: 'r-assoc', code: 'BOARD_ASSOCIATE', maxHolders: null }

/** The overlap filter the rules count with (open end when `end` is null). */
const overlapping = (start: Date, end: Date | null) => ({
  AND: [
    end ? { OR: [{ startDate: null }, { startDate: { lte: end } }] } : {},
    { OR: [{ endDate: null }, { endDate: { gte: start } }] },
  ],
})

/** "Current" seats: not ended, whether or not they've started. */
const notEndedBy = (date: Date) => ({ OR: [{ endDate: null }, { endDate: { gte: date } }] })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-03-15T15:30:00.000Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

interface Seat {
  committee?: object | null
  role?: object | null
  person?: object | null
  owns?: number
  /** committeeMember.count results: same person, same role, all members. */
  samePerson?: number
  sameRole?: number
  members?: number
}

/** A fake database for the seat rules. */
function seatSetup({
  committee = board,
  role = president,
  person = { archivedAt: null },
  owns = 1,
  samePerson = 0,
  sameRole = 0,
  members = 0,
}: Seat = {}): MockPrisma {
  const prisma = mockPrisma()
  prisma.committee.findUnique.mockResolvedValue(committee)
  prisma.role.findUnique.mockResolvedValue(role)
  prisma.person.findUnique.mockResolvedValue(person)
  prisma.unitOwner.count.mockResolvedValue(owns)
  prisma.committeeMember.count.mockImplementation(({ where }: { where: object }) =>
    Promise.resolve('personId' in where ? samePerson : 'roleId' in where ? sameRole : members),
  )
  prisma.committeeMember.create.mockImplementation(({ data }: { data: object }) =>
    Promise.resolve({ id: 'm1', ...data }),
  )
  return prisma
}

const seatInput = { committeeId: 'c-board', personId: 'p1', roleCode: 'BOARD_PRESIDENT' }
const add = (prisma: MockPrisma, input: object = {}) =>
  run(
    committeeMutations.addCommitteeMember,
    {},
    { input: { ...seatInput, ...input } },
    mockContext(prisma),
  )

describe('currentCommittee', () => {
  it('is the latest started on or before the day', async () => {
    const prisma = mockPrisma()
    prisma.committee.findFirst.mockResolvedValueOnce(board)
    await expect(currentCommittee(prisma as never, 'BOARD')).resolves.toBe(board)
    expect(prisma.committee.findFirst).toHaveBeenCalledTimes(1)
    expect(prisma.committee.findFirst).toHaveBeenCalledWith({
      where: { type: 'BOARD', buildingId: undefined, startDate: { lte: day('2027-03-15') } },
      orderBy: { startDate: 'desc' },
    })
  })

  it('falls back to the earliest upcoming one, in a building', async () => {
    const prisma = mockPrisma()
    prisma.committee.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(board)
    await expect(currentCommittee(prisma as never, 'BOARD', day('2026-12-21'), 'b1')).resolves.toBe(
      board,
    )
    expect(prisma.committee.findFirst).toHaveBeenLastCalledWith({
      where: { type: 'BOARD', buildingId: 'b1', startDate: { gt: day('2026-12-21') } },
      orderBy: { startDate: 'asc' },
    })
  })
})

describe('dayWithin', () => {
  const ended = { ...board, endDate: day('2027-12-31') }
  it.each([
    ['before the start: the first day', day('2026-12-21'), day('2027-01-01')],
    ['within: the day itself', day('2027-06-01'), day('2027-06-01')],
    ['after the end: the last day', day('2028-02-01'), day('2027-12-31')],
  ])('%s', (_name, asked, expected) => {
    expect(dayWithin(ended as never, asked)).toEqual(expected)
  })
})

describe('addCommitteeMember', () => {
  it('locks the committee, checks the rules and creates the seat with open dates', async () => {
    const prisma = seatSetup()
    await expect(add(prisma)).resolves.toMatchObject({ id: 'm1', roleId: 'r-pres' })
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1)
    expect(prisma.$queryRaw.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining([expect.stringContaining('FOR UPDATE')]),
    )
    expect(prisma.committeeMember.count).toHaveBeenCalledWith({
      where: {
        committeeId: 'c-board',
        id: undefined,
        ...overlapping(day('2027-01-01'), null),
        personId: 'p1',
      },
    })
    expect(prisma.committeeMember.create).toHaveBeenCalledWith({
      data: {
        committeeId: 'c-board',
        personId: 'p1',
        roleId: 'r-pres',
        startDate: null,
        endDate: null,
      },
    })
  })

  it.each<[string, Seat, object, string, RegExp]>([
    ['an unknown committee', { committee: null }, {}, 'BAD_USER_INPUT', /no committee/],
    ['an unknown role', { role: null }, {}, 'BAD_USER_INPUT', /No role/],
    [
      'a role of another committee type',
      { committee: disciplinary },
      {},
      'BAD_USER_INPUT',
      /BOARD role, not a DISCIPLINARY/,
    ],
    ['an unknown person', { person: null }, {}, 'BAD_USER_INPUT', /no person/],
    [
      'an archived person',
      { person: { archivedAt: day('2027-01-05') } },
      {},
      'BAD_USER_INPUT',
      /archived/,
    ],
    ['a board member who owns no unit', { owns: 0 }, {}, 'BAD_USER_INPUT', /own a unit/],
    [
      'a start before the committee',
      {},
      { startDate: day('2026-06-01') },
      'BAD_USER_INPUT',
      /committee's period/,
    ],
    [
      'an end after the committee',
      { committee: { ...board, endDate: day('2027-12-31') } },
      { endDate: day('2028-01-31') },
      'BAD_USER_INPUT',
      /committee's period/,
    ],
    [
      'an end before the start',
      {},
      { startDate: day('2027-05-01'), endDate: day('2027-04-01') },
      'BAD_USER_INPUT',
      /before startDate/,
    ],
    ['a second seat for the same person', { samePerson: 1 }, {}, 'CONFLICT', /already has a seat/],
    ['a full role', { sameRole: 1 }, {}, 'CONFLICT', /President allows 1/],
    [
      'a full committee',
      { role: associate, members: 12 },
      { roleCode: 'BOARD_ASSOCIATE' },
      'CONFLICT',
      /allows 12 members/,
    ],
  ])('refuses %s', async (_name, seat, input, code, message) => {
    const prisma = seatSetup(seat)
    await expectGraphQLError(add(prisma, input), code, message)
    expect(prisma.committeeMember.create).not.toHaveBeenCalled()
  })

  it('lets a non-owner sit on other committees', async () => {
    const prisma = seatSetup({
      committee: disciplinary,
      role: { ...associate, code: 'DISCIPLINARY_MEMBER', committeeType: 'DISCIPLINARY' },
      owns: 0,
    })
    await add(prisma, { committeeId: 'c-dis', roleCode: 'DISCIPLINARY_MEMBER' })
    expect(prisma.unitOwner.count).not.toHaveBeenCalled()
    expect(prisma.committeeMember.create).toHaveBeenCalled()
  })

  it('counts only overlapping seats of active people, and skips limits that are not set', async () => {
    const prisma = seatSetup({ committee: { ...board, maxMembers: null }, role: associate })
    await add(prisma, {
      roleCode: 'BOARD_ASSOCIATE',
      startDate: day('2027-02-01'),
      endDate: day('2027-06-30'),
    })
    // Only the same-person check: no role limit, no committee limit.
    expect(prisma.committeeMember.count).toHaveBeenCalledTimes(1)
    expect(prisma.committeeMember.count).toHaveBeenCalledWith({
      where: expect.objectContaining(overlapping(day('2027-02-01'), day('2027-06-30'))) as object,
    })

    const full = seatSetup({ role: associate, members: 11 })
    await add(full, { roleCode: 'BOARD_ASSOCIATE' })
    expect(full.committeeMember.count).toHaveBeenLastCalledWith({
      where: {
        committeeId: 'c-board',
        id: undefined,
        ...overlapping(day('2027-01-01'), null),
        person: { archivedAt: null },
      },
    })
  })
})

describe('updateCommitteeMember', () => {
  const stored = {
    id: 'm1',
    committeeId: 'c-board',
    personId: 'p1',
    roleId: 'r-pres',
    startDate: day('2027-02-01'),
    endDate: null,
    role: president,
  }

  it('keeps omitted fields and re-checks the rules without counting this seat', async () => {
    const prisma = seatSetup()
    prisma.committeeMember.findUnique.mockResolvedValue(stored)
    await run(
      committeeMutations.updateCommitteeMember,
      {},
      { id: 'm1', input: { endDate: day('2027-12-31') } },
      mockContext(prisma),
    )
    expect(prisma.role.findUnique).toHaveBeenCalledWith({ where: { code: 'BOARD_PRESIDENT' } })
    expect(prisma.committeeMember.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: { not: 'm1' } }) as object,
    })
    expect(prisma.committeeMember.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { roleId: 'r-pres', startDate: day('2027-02-01'), endDate: day('2027-12-31') },
    })
  })

  it('null clears a date; roleCode cannot be null', async () => {
    const prisma = seatSetup()
    prisma.committeeMember.findUnique.mockResolvedValue(stored)
    const context = mockContext(prisma)
    await run(
      committeeMutations.updateCommitteeMember,
      {},
      { id: 'm1', input: { startDate: null } },
      context,
    )
    expect(prisma.committeeMember.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { roleId: 'r-pres', startDate: null, endDate: null },
    })
    await expectGraphQLError(
      run(
        committeeMutations.updateCommitteeMember,
        {},
        { id: 'm1', input: { roleCode: null } },
        context,
      ),
      'BAD_USER_INPUT',
    )
  })

  it('refuses an unknown seat, and a change that breaks a rule', async () => {
    const missing = seatSetup()
    missing.committeeMember.findUnique.mockResolvedValue(null)
    await expectGraphQLError(
      run(
        committeeMutations.updateCommitteeMember,
        {},
        { id: 'x', input: {} },
        mockContext(missing),
      ),
      'BAD_USER_INPUT',
    )

    const full = seatSetup({ sameRole: 1 })
    full.committeeMember.findUnique.mockResolvedValue({ ...stored, endDate: day('2027-06-30') })
    await expectGraphQLError(
      run(
        committeeMutations.updateCommitteeMember,
        {},
        { id: 'm1', input: { endDate: null } },
        mockContext(full),
      ),
      'CONFLICT',
    )
    expect(full.committeeMember.update).not.toHaveBeenCalled()
  })

  it('removeCommitteeMember deletes by id', async () => {
    const prisma = mockPrisma()
    await run(committeeMutations.removeCommitteeMember, {}, { id: 'm1' }, mockContext(prisma))
    expect(prisma.committeeMember.delete).toHaveBeenCalledWith({ where: { id: 'm1' } })
  })
})

describe('committee mutations', () => {
  const input = {
    buildingId: 'b1',
    type: 'BOARD',
    name: 'Board',
    description: 'd',
    startDate: day('2029-01-01'),
  }

  it('createCommittee checks the building, the dates and maxMembers', async () => {
    const prisma = mockPrisma()
    prisma.building.findUnique.mockResolvedValueOnce({ id: 'b1' }).mockResolvedValueOnce(null)
    const context = mockContext(prisma)
    await run(committeeMutations.createCommittee, {}, { input }, context)
    expect(prisma.committee.create).toHaveBeenCalledWith({ data: input })
    await expectGraphQLError(
      run(committeeMutations.createCommittee, {}, { input }, context),
      'BAD_USER_INPUT',
      /no building/,
    )
    await expectGraphQLError(
      run(
        committeeMutations.createCommittee,
        {},
        { input: { ...input, endDate: day('2028-12-31') } },
        context,
      ),
      'BAD_USER_INPUT',
    )
    await expectGraphQLError(
      run(committeeMutations.createCommittee, {}, { input: { ...input, maxMembers: 0 } }, context),
      'BAD_USER_INPUT',
    )
  })

  it('updateCommittee refuses a period that would leave members outside it', async () => {
    const prisma = mockPrisma()
    prisma.committee.findUnique.mockResolvedValue(board)
    prisma.committeeMember.count.mockResolvedValue(1)
    await expectGraphQLError(
      run(
        committeeMutations.updateCommittee,
        {},
        { id: 'c-board', input: { startDate: day('2027-08-01') } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
      /outside the new period/,
    )
    expect(prisma.committeeMember.count).toHaveBeenCalledWith({
      where: {
        committeeId: 'c-board',
        OR: [{ startDate: { lt: day('2027-08-01') } }, { endDate: { lt: day('2027-08-01') } }],
      },
    })
    expect(prisma.committee.update).not.toHaveBeenCalled()
  })

  it('updateCommittee keeps omitted fields; null clears the end and maxMembers', async () => {
    const prisma = mockPrisma()
    prisma.committee.findUnique.mockResolvedValue({ ...board, endDate: day('2028-12-31') })
    prisma.committeeMember.count.mockResolvedValue(0)
    const context = mockContext(prisma)
    await run(
      committeeMutations.updateCommittee,
      {},
      { id: 'c-board', input: { endDate: null, maxMembers: null } },
      context,
    )
    expect(prisma.committee.update).toHaveBeenCalledWith({
      where: { id: 'c-board' },
      data: {
        name: undefined,
        description: undefined,
        startDate: day('2027-01-01'),
        endDate: null,
        maxMembers: null,
      },
    })
    await expectGraphQLError(
      run(
        committeeMutations.updateCommittee,
        {},
        { id: 'c-board', input: { name: null } },
        context,
      ),
      'BAD_USER_INPUT',
    )
    prisma.committee.findUnique.mockResolvedValue(null)
    await expectGraphQLError(
      run(committeeMutations.updateCommittee, {}, { id: 'x', input: {} }, context),
      'BAD_USER_INPUT',
    )
  })

  it('deleteCommittee is a CONFLICT while it has members or documents', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    prisma.committeeMember.count.mockResolvedValue(2)
    await expectGraphQLError(
      run(committeeMutations.deleteCommittee, {}, { id: 'c-board' }, context),
      'CONFLICT',
      /members/,
    )
    prisma.committeeMember.count.mockResolvedValue(0)
    prisma.document.count.mockResolvedValue(1)
    await expectGraphQLError(
      run(committeeMutations.deleteCommittee, {}, { id: 'c-board' }, context),
      'CONFLICT',
      /documents/,
    )
    prisma.document.count.mockResolvedValue(0)
    await run(committeeMutations.deleteCommittee, {}, { id: 'c-board' }, context)
    expect(prisma.committee.delete).toHaveBeenCalledWith({ where: { id: 'c-board' } })
  })

  it('committeeById finds one', async () => {
    const prisma = mockPrisma()
    await run(committeeQueries.committeeById, {}, { id: 'c-board' }, mockContext(prisma))
    expect(prisma.committee.findUnique).toHaveBeenCalledWith({ where: { id: 'c-board' } })
  })
})

describe('Committee fields', () => {
  it('building is the one it belongs to', async () => {
    const prisma = mockPrisma()
    await run(Committee.building, { id: 'c1', buildingId: 'b1' }, {}, mockContext(prisma))
    expect(prisma.building.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'b1' } })
  })

  it('isActive is true within the period', () => {
    expect(Committee.isActive).toBeTypeOf('function')
    const isActive = Committee.isActive as (committee: object) => boolean
    expect(isActive(board)).toBe(true)
    expect(isActive({ ...board, startDate: day('2028-01-01') })).toBe(false)
    expect(isActive({ ...board, endDate: day('2027-03-14') })).toBe(false)
  })

  it('members of an upcoming committee are read on its first day, with person and role', async () => {
    const prisma = mockPrisma()
    const members = mockRelation(prisma.committee, 'members', [])
    const upcoming = { ...board, startDate: day('2028-01-01') }
    await run(
      Committee.members,
      upcoming,
      { current: true, filterByStatus: 'ACTIVE' },
      mockContext(prisma),
    )
    expect(members).toHaveBeenCalledWith({
      where: { ...notEndedBy(day('2028-01-01')), person: { archivedAt: null } },
      include: { person: true, role: true },
      orderBy: [{ role: { sortOrder: 'asc' } }, { person: { name: 'asc' } }],
    })
  })

  it('members(current: false, ALL) lists every seat', async () => {
    const prisma = mockPrisma()
    const members = mockRelation(prisma.committee, 'members', [])
    await run(
      Committee.members,
      board,
      { current: false, filterByStatus: 'ALL' },
      mockContext(prisma),
    )
    expect(members).toHaveBeenCalledWith(expect.objectContaining({ where: { person: {} } }))
  })

  it('documents come from the batch loader, optionally of one type', async () => {
    const prisma = mockPrisma()
    const documentsByResource = vi.fn().mockResolvedValue([
      { id: 'd1', type: 'MINUTE' },
      { id: 'd2', type: 'GENERAL' },
    ])
    const context = mockContext(prisma, { documentsByResource })
    await expect(run(Committee.documents, board, { type: 'MINUTE' }, context)).resolves.toEqual([
      { id: 'd1', type: 'MINUTE' },
    ])
    await expect(run(Committee.documents, board, {}, context)).resolves.toHaveLength(2)
    expect(documentsByResource).toHaveBeenCalledWith('COMMITTEE', 'c-board')
  })
})

describe('CommitteeMember fields', () => {
  const seat = { id: 'm1', committeeId: 'c-board', personId: 'p1', roleId: 'r-pres' }

  it('uses the role loaded with the list, without a query', async () => {
    const prisma = mockPrisma()
    const loaded = { ...seat, role: president, startDate: null, endDate: null }
    await expect(run(CommitteeMember.title, loaded, {}, mockContext(prisma))).resolves.toBe(
      'President',
    )
    await expect(run(CommitteeMember.roleCode, loaded, {}, mockContext(prisma))).resolves.toBe(
      'BOARD_PRESIDENT',
    )
    expect(prisma.role.findUniqueOrThrow).not.toHaveBeenCalled()
  })

  it('loads the role when the seat came without it', async () => {
    const prisma = mockPrisma()
    prisma.role.findUniqueOrThrow.mockResolvedValue(president)
    await run(
      CommitteeMember.role,
      { ...seat, startDate: null, endDate: null },
      {},
      mockContext(prisma),
    )
    expect(prisma.role.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'r-pres' } })
  })

  it.each([
    ['open dates in a running committee', null, null, board, true],
    ['started today', '2027-03-15', null, board, true],
    ['ended yesterday', null, '2027-03-14', board, false],
    ['starts tomorrow', '2027-03-16', null, board, false],
    [
      'open dates in an upcoming committee',
      null,
      null,
      { ...board, startDate: day('2028-01-01') },
      false,
    ],
  ])('isCurrent: %s', async (_name, start, end, committee, expected) => {
    const prisma = mockPrisma()
    prisma.committee.findUniqueOrThrow.mockResolvedValue(committee)
    const member = { ...seat, startDate: start && day(start), endDate: end && day(end) }
    await expect(run(CommitteeMember.isCurrent, member, {}, mockContext(prisma))).resolves.toBe(
      expected,
    )
  })
})

describe('person committee fields', () => {
  it('isMember is true when the person owns a unit', async () => {
    const prisma = mockPrisma()
    const ownerships = mockRelation(prisma.person, 'ownerships', [{ id: 'o1' }])
    await expect(
      run(personCommitteeFields.isMember, { id: 'p1', archivedAt: null }, {}, mockContext(prisma)),
    ).resolves.toBe(true)
    expect(ownerships).toHaveBeenCalledWith({ select: { id: true }, take: 1 })
    mockRelation(prisma.person, 'ownerships', [])
    await expect(
      run(personCommitteeFields.isMember, { id: 'p1' }, {}, mockContext(prisma)),
    ).resolves.toBe(false)
  })

  it('isMember is false while archived, without a query', async () => {
    const prisma = mockPrisma()
    await expect(
      run(
        personCommitteeFields.isMember,
        { id: 'p1', archivedAt: day('2027-01-01') },
        {},
        mockContext(prisma),
      ),
    ).resolves.toBe(false)
    expect(prisma.person.findUnique).not.toHaveBeenCalled()
  })

  it('committeeMemberships(current) counts seats that have not ended, on committees that have not ended', async () => {
    const prisma = mockPrisma()
    const seats = mockRelation(prisma.person, 'committeeMemberships', [])
    await run(
      personCommitteeFields.committeeMemberships,
      { id: 'p1' },
      { current: true },
      mockContext(prisma),
    )
    const today = day('2027-03-15')
    expect(seats).toHaveBeenCalledWith({
      where: {
        ...notEndedBy(today),
        committee: notEndedBy(today),
      },
      include: { role: true, committee: true },
      orderBy: [{ committee: { type: 'asc' } }, { role: { sortOrder: 'asc' } }],
    })
    await run(
      personCommitteeFields.committeeMemberships,
      { id: 'p1' },
      { current: false },
      mockContext(prisma),
    )
    expect(seats).toHaveBeenLastCalledWith(expect.objectContaining({ where: {} }))
  })

  it('committeeMemberships(current) keeps only the current committee of each type', async () => {
    const prisma = mockPrisma()
    const next = { ...board, id: 'c-next', startDate: day('2028-01-01') }
    const seats = [
      { id: 's1', committee: board },
      { id: 's2', committee: next },
      { id: 's3', committee: disciplinary },
    ]
    mockRelation(prisma.person, 'committeeMemberships', seats)
    prisma.committee.findFirst.mockImplementation(({ where }: { where: { type: string } }) =>
      Promise.resolve(where.type === 'BOARD' ? board : disciplinary),
    )
    await expect(
      run(
        personCommitteeFields.committeeMemberships,
        { id: 'p1' },
        { current: true },
        mockContext(prisma),
      ),
    ).resolves.toEqual([seats[0], seats[2]])
    expect(prisma.committee.findFirst).toHaveBeenCalledTimes(2)
  })
})
