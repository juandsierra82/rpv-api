import { describe, expect, it } from 'vitest'
import { expectGraphQLError, mockContext, mockPrisma, run } from '../../test/helpers.ts'
import { announcementMutations, announcementQueries } from './announcements.ts'

describe('announcement queries', () => {
  it('announcements are newest first', async () => {
    const prisma = mockPrisma()
    prisma.announcement.findMany.mockResolvedValue([])
    await run(announcementQueries.announcements, {}, {}, mockContext(prisma))
    expect(prisma.announcement.findMany).toHaveBeenCalledWith({
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    })
  })

  it('announcement finds one by id', async () => {
    const prisma = mockPrisma()
    prisma.announcement.findUnique.mockResolvedValue({ id: 'a1' })
    await expect(
      run(announcementQueries.announcement, {}, { id: 'a1' }, mockContext(prisma)),
    ).resolves.toEqual({ id: 'a1' })
  })
})

describe('announcement mutations', () => {
  const date = new Date('2027-01-14T00:00:00.000Z')

  it('createAnnouncement stores the input', async () => {
    const prisma = mockPrisma()
    const input = { date, title: 'Board Meeting', body: '7 PM' }
    await run(announcementMutations.createAnnouncement, {}, { input }, mockContext(prisma))
    expect(prisma.announcement.create).toHaveBeenCalledWith({ data: input })
  })

  it('updateAnnouncement changes only what is sent', async () => {
    const prisma = mockPrisma()
    await run(
      announcementMutations.updateAnnouncement,
      {},
      { id: 'a1', input: { title: 'New title' } },
      mockContext(prisma),
    )
    expect(prisma.announcement.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { date: undefined, title: 'New title', body: undefined },
    })
  })

  it.each(['date', 'title', 'body'])('updateAnnouncement rejects a null %s', async (field) => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        announcementMutations.updateAnnouncement,
        {},
        { id: 'a1', input: { [field]: null } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
    )
    expect(prisma.announcement.update).not.toHaveBeenCalled()
  })

  it('deleteAnnouncement deletes by id', async () => {
    const prisma = mockPrisma()
    await run(announcementMutations.deleteAnnouncement, {}, { id: 'a1' }, mockContext(prisma))
    expect(prisma.announcement.delete).toHaveBeenCalledWith({ where: { id: 'a1' } })
  })
})
