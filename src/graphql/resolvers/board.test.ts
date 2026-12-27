import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockContext, mockPrisma, mockRelation, run } from '../../test/helpers.ts'
import { BoardMember, boardQueries } from './board.ts'

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const servingOn = (date: Date) => ({
  AND: [
    { OR: [{ startDate: null }, { startDate: { lte: date } }] },
    { OR: [{ endDate: null }, { endDate: { gte: date } }] },
  ],
})
const notEndedBy = (date: Date) => ({ OR: [{ endDate: null }, { endDate: { gte: date } }] })
const activeOnly = { person: { archivedAt: null } }
const list = {
  include: { person: true, role: true },
  orderBy: [{ role: { sortOrder: 'asc' } }, { person: { name: 'asc' } }],
}
const board = { id: 'c-board', type: 'BOARD', startDate: day('2027-01-01'), endDate: null }
const seat = { id: 'a1', personId: 'p1', roleId: 'r-pres', startDate: null, endDate: null }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-03-15T15:30:00.000Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('board queries', () => {
  it("board lists the current BOARD committee's seats of active people, by role then name", async () => {
    const prisma = mockPrisma()
    prisma.committee.findFirst.mockResolvedValue(board)
    await run(boardQueries.board, {}, {}, mockContext(prisma))
    expect(prisma.committee.findFirst).toHaveBeenCalledWith({
      where: { type: 'BOARD', buildingId: undefined, startDate: { lte: day('2027-03-15') } },
      orderBy: { startDate: 'desc' },
    })
    expect(prisma.committeeMember.findMany).toHaveBeenCalledWith({
      where: { committeeId: 'c-board', ...notEndedBy(day('2027-03-15')), ...activeOnly },
      ...list,
    })
  })

  it('board before the committee starts shows its first day; asOf picks another day', async () => {
    const prisma = mockPrisma()
    prisma.committee.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(board)
    await run(boardQueries.board, {}, { asOf: day('2026-12-21') }, mockContext(prisma))
    expect(prisma.committeeMember.findMany).toHaveBeenCalledWith({
      where: { committeeId: 'c-board', ...servingOn(day('2027-01-01')), ...activeOnly },
      ...list,
    })
  })

  it('board is empty without a BOARD committee', async () => {
    const prisma = mockPrisma()
    prisma.committee.findFirst.mockResolvedValue(null)
    await expect(run(boardQueries.board, {}, {}, mockContext(prisma))).resolves.toEqual([])
    expect(prisma.committeeMember.findMany).not.toHaveBeenCalled()
  })

  it('boardMember finds a seat only on a BOARD committee, held by an active person', async () => {
    const prisma = mockPrisma()
    await run(boardQueries.boardMember, {}, { id: 'a1' }, mockContext(prisma))
    expect(prisma.committeeMember.findFirst).toHaveBeenCalledWith({
      where: { id: 'a1', committee: { type: 'BOARD' }, ...activeOnly },
      include: list.include,
    })
  })
})

describe('BoardMember fields', () => {
  it('flattens the person, the role title and the units', async () => {
    const prisma = mockPrisma()
    prisma.person.findUniqueOrThrow.mockResolvedValue({
      id: 'p1',
      name: 'Jane Doe',
      email: 'jane@example.com',
      phone: '305-555-0101',
      photoUrl: null,
    })
    prisma.role.findUniqueOrThrow.mockResolvedValue({ code: 'BOARD_PRESIDENT', name: 'President' })
    const ownerships = mockRelation(prisma.person, 'ownerships', [
      { unit: { number: '304' } },
      { unit: { number: '203' } },
    ])
    const context = mockContext(prisma)

    await expect(run(BoardMember.name, seat, {}, context)).resolves.toBe('Jane Doe')
    await expect(run(BoardMember.email, seat, {}, context)).resolves.toBe('jane@example.com')
    await expect(run(BoardMember.phone, seat, {}, context)).resolves.toBe('305-555-0101')
    await expect(run(BoardMember.photoUrl, seat, {}, context)).resolves.toBeNull()
    await expect(run(BoardMember.title, seat, {}, context)).resolves.toBe('President')
    await expect(run(BoardMember.roleCode, seat, {}, context)).resolves.toBe('BOARD_PRESIDENT')
    await expect(run(BoardMember.unit, seat, {}, context)).resolves.toBe('203, 304')
    await expect(run(BoardMember.unitNumbers, seat, {}, context)).resolves.toEqual(['203', '304'])
    expect(prisma.role.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'r-pres' } })
    expect(ownerships).toHaveBeenCalledWith({ select: { unit: { select: { number: true } } } })
  })

  it('uses the person and role loaded with the list, and maps the dates', async () => {
    const prisma = mockPrisma()
    const loaded = {
      ...seat,
      startDate: day('2027-02-01'),
      person: { id: 'p1', name: 'Jane Doe', email: null, phone: null, photoUrl: null },
      role: { code: 'BOARD_PRESIDENT', name: 'President' },
    }
    const context = mockContext(prisma)
    await expect(run(BoardMember.name, loaded, {}, context)).resolves.toBe('Jane Doe')
    await expect(run(BoardMember.title, loaded, {}, context)).resolves.toBe('President')
    await expect(run(BoardMember.serviceStart, loaded, {}, context)).resolves.toEqual(
      day('2027-02-01'),
    )
    await expect(run(BoardMember.serviceEnd, loaded, {}, context)).resolves.toBeNull()
    expect(prisma.person.findUniqueOrThrow).not.toHaveBeenCalled()
    expect(prisma.role.findUniqueOrThrow).not.toHaveBeenCalled()
  })
})
