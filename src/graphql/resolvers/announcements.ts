import type { MutationResolvers, QueryResolvers } from '../generated/resolvers-types.ts'
import { notNull } from '../errors.ts'

export const announcementQueries: QueryResolvers = {
  announcements: (_parent, _args, { prisma }) =>
    prisma.announcement.findMany({ orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] }),
  announcement: (_parent, { id }, { prisma }) => prisma.announcement.findUnique({ where: { id } }),
}

export const announcementMutations: MutationResolvers = {
  createAnnouncement: (_parent, { input }, { prisma }) =>
    prisma.announcement.create({ data: input }),
  updateAnnouncement: (_parent, { id, input }, { prisma }) =>
    prisma.announcement.update({
      where: { id },
      data: {
        date: notNull(input.date, 'date'),
        title: notNull(input.title, 'title'),
        body: notNull(input.body, 'body'),
      },
    }),
  deleteAnnouncement: (_parent, { id }, { prisma }) =>
    prisma.announcement.delete({ where: { id } }),
}
