import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockContext, mockPrisma, mockRelation, run } from '../../test/helpers.ts'
import { BoardMember, boardQueries } from './board.ts'

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const servingOn = (date: Date) => ({
  AND: [
    { OR: [{ serviceStart: null }, { serviceStart: { lte: date } }] },
    { OR: [{ serviceEnd: null }, { serviceEnd: { gte: date } }] },
  ],
})
const order = [{ role: { sortOrder: 'asc' } }, { person: { name: 'asc' } }]
const seat = { id: 'a1', personId: 'p1', roleId: 'r-pres', serviceStart: null, serviceEnd: null }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-03-15T15:30:00.000Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('board queries', () => {
  it('board lists today’s board seats by role order, then name', async () => {
    const prisma = mockPrisma()
    await run(boardQueries.board, {}, {}, mockContext(prisma))
    expect(prisma.personRole.findMany).toHaveBeenCalledWith({
      where: { ...servingOn(day('2027-03-15')), role: { isBoard: true } },
      orderBy: order,
    })
  })

  it('board(asOf) shows the board on another day', async () => {
    const prisma = mockPrisma()
    await run(boardQueries.board, {}, { asOf: day('2025-06-01') }, mockContext(prisma))
    expect(prisma.personRole.findMany).toHaveBeenCalledWith({
      where: { ...servingOn(day('2025-06-01')), role: { isBoard: true } },
      orderBy: order,
    })
  })

  it('boardMember finds a seat only if it is a board role', async () => {
    const prisma = mockPrisma()
    await run(boardQueries.boardMember, {}, { id: 'a1' }, mockContext(prisma))
    expect(prisma.personRole.findFirst).toHaveBeenCalledWith({
      where: { id: 'a1', role: { isBoard: true } },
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
})
