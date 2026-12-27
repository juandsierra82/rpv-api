import { describe, expect, it } from 'vitest'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  prismaError,
  run,
  type MockPrisma,
} from '../../test/helpers.ts'
import { Document } from './documents.ts'
import { hasTags, tagMutations, tagQueries, toTags } from './tags.ts'
import { Transaction } from './transactions.ts'
import { Vendor } from './vendors.ts'

const mutate = (name: keyof typeof tagMutations, args: object, prisma: MockPrisma) =>
  run(tagMutations[name], {}, args, mockContext(prisma))
const roof = { id: 't1', name: 'Roof', archivedAt: null, taggings: [] }
const safety = { id: 't2', name: 'Safety', archivedAt: null, taggings: [] }
const archivedAt = new Date('2027-01-01T00:00:00.000Z')

describe('hasTags', () => {
  it('asks for every tag, and filters nothing without any', () => {
    expect(hasTags(['t1', 't2'])).toEqual({
      AND: [{ taggings: { some: { tagId: 't1' } } }, { taggings: { some: { tagId: 't2' } } }],
    })
    for (const none of [[], null, undefined]) expect(hasTags(none)).toEqual({})
  })
})

describe('tags query', () => {
  it.each([
    ['ACTIVE', { archivedAt: null }],
    ['ARCHIVED', { archivedAt: { not: null } }],
    ['ALL', {}],
  ])('lists %s tags by name', async (filterByStatus, where) => {
    const prisma = mockPrisma()
    await run(tagQueries.tags, {}, { filterByStatus }, mockContext(prisma))
    expect(prisma.tag.findMany).toHaveBeenCalledWith({ where, orderBy: { name: 'asc' } })
  })
})

describe('createTag and updateTag', () => {
  it('createTag tidies the spaces in the name', async () => {
    const prisma = mockPrisma()
    await mutate('createTag', { input: { name: '  Roof   repair ' } }, prisma)
    expect(prisma.tag.create).toHaveBeenCalledWith({ data: { name: 'Roof repair' } })
  })

  it('updateTag leaves out what is not sent', async () => {
    const prisma = mockPrisma()
    await mutate('updateTag', { id: 't1', input: { description: null } }, prisma)
    expect(prisma.tag.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { name: undefined, description: null },
    })
  })

  it('say which name is taken', async () => {
    const prisma = mockPrisma()
    prisma.tag.create.mockRejectedValue(prismaError('P2002'))
    prisma.tag.update.mockRejectedValue(prismaError('P2002'))
    const message = 'There is already a tag named "roof"'
    const input = { name: 'roof' }
    await expectGraphQLError(mutate('createTag', { input }, prisma), 'CONFLICT', message)
    await expectGraphQLError(mutate('updateTag', { id: 't2', input }, prisma), 'CONFLICT', message)
  })

  it('pass other database errors on', async () => {
    const prisma = mockPrisma()
    const missing = prismaError('P2025')
    prisma.tag.update.mockRejectedValue(missing)
    await expect(mutate('updateTag', { id: 'x', input: { name: 'a' } }, prisma)).rejects.toBe(
      missing,
    )
  })

  it.each([
    ['createTag', { input: { name: ' ' } }],
    ['updateTag', { id: 't1', input: { name: '' } }],
    ['updateTag', { id: 't1', input: { name: null } }],
  ] as const)('%s rejects %j', async (name, args) => {
    await expectGraphQLError(mutate(name, args, mockPrisma()), 'BAD_USER_INPUT')
  })
})

describe('archiving and deleting', () => {
  it('archiveTag keeps the first date', async () => {
    const prisma = mockPrisma()
    prisma.tag.findUnique.mockResolvedValueOnce(roof)
    await mutate('archiveTag', { id: 't1' }, prisma)
    expect(prisma.tag.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { archivedAt: expect.any(Date) as Date },
    })
    const archived = { ...roof, archivedAt }
    prisma.tag.findUnique.mockResolvedValueOnce(archived)
    await expect(mutate('archiveTag', { id: 't1' }, prisma)).resolves.toBe(archived)
    expect(prisma.tag.update).toHaveBeenCalledOnce()
  })

  it('unarchiveTag clears the date', async () => {
    const prisma = mockPrisma()
    prisma.tag.findUnique.mockResolvedValue({ ...roof, archivedAt })
    await mutate('unarchiveTag', { id: 't1' }, prisma)
    expect(prisma.tag.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { archivedAt: null },
    })
  })

  it('archiveTag is NOT_FOUND when missing', async () => {
    const prisma = mockPrisma()
    prisma.tag.findUnique.mockResolvedValue(null)
    await expectGraphQLError(mutate('archiveTag', { id: 'x' }, prisma), 'NOT_FOUND')
  })

  it('deleteTag only deletes one that is not in use', async () => {
    const prisma = mockPrisma()
    prisma.tagging.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0)
    await expectGraphQLError(mutate('deleteTag', { id: 't1' }, prisma), 'CONFLICT', /in use/)
    expect(prisma.tag.delete).not.toHaveBeenCalled()
    await mutate('deleteTag', { id: 't1' }, prisma)
    expect(prisma.tag.delete).toHaveBeenCalledWith({ where: { id: 't1' } })
  })
})

describe('setTags', () => {
  const set = (prisma: MockPrisma, type: string, tagIds: string[]) =>
    mutate('setTags', { type, id: 'r1', tagIds }, prisma)

  it.each([
    ['PROJECT', 'project', 'projectId', { id: 'r1' }],
    ['VENDOR', 'vendor', 'vendorId', { id: 'r1' }],
    ['DOCUMENT', 'document', 'documentId', { id: 'r1', deletedAt: null }],
    ['TRANSACTION', 'transaction', 'transactionId', { id: 'r1' }],
  ] as const)('replaces the tags of a %s', async (type, model, column, where) => {
    const prisma = mockPrisma()
    prisma[model].count.mockResolvedValue(1)
    prisma.tag.findMany.mockResolvedValue([roof, safety])
    await expect(set(prisma, type, ['t2', 't1', 't1'])).resolves.toEqual([roof, safety])
    expect(prisma[model].count).toHaveBeenCalledWith({ where })
    expect(prisma.tagging.deleteMany).toHaveBeenCalledWith({
      where: { [column]: 'r1', tagId: { notIn: ['t2', 't1', 't1'] } },
    })
    expect(prisma.tagging.createMany).toHaveBeenCalledWith({
      data: [
        { [column]: 'r1', tagId: 't1' },
        { [column]: 'r1', tagId: 't2' },
      ],
      skipDuplicates: true,
    })
  })

  it.each([
    ['a missing record', 0, [roof], 'NOT_FOUND'],
    ['an unknown tag', 1, [], 'BAD_USER_INPUT'],
    ['adding an archived tag', 1, [{ ...roof, archivedAt }], 'BAD_USER_INPUT'],
  ])('rejects %s', async (_case, records, tags, code) => {
    const prisma = mockPrisma()
    prisma.project.count.mockResolvedValue(records)
    prisma.tag.findMany.mockResolvedValue(tags)
    await expectGraphQLError(set(prisma, 'PROJECT', ['t1']), code)
    expect(prisma.tagging.deleteMany).not.toHaveBeenCalled()
  })

  it('keeps an archived tag the record already has', async () => {
    const prisma = mockPrisma()
    prisma.project.count.mockResolvedValue(1)
    const kept = { ...roof, archivedAt, taggings: [{ id: 'x' }] }
    prisma.tag.findMany.mockResolvedValue([kept])
    await expect(set(prisma, 'PROJECT', ['t1'])).resolves.toEqual([kept])
  })
})

describe('tags fields', () => {
  it.each([
    ['vendor', Vendor.tags],
    ['document', Document.tags],
    ['transaction', Transaction.tags],
  ] as const)('a %s lists its tags by name', async (model, resolver) => {
    const prisma = mockPrisma()
    const taggings = mockRelation(prisma[model], 'taggings', [{ tag: roof }])
    await expect(run(resolver, { id: 'r1' }, {}, mockContext(prisma))).resolves.toEqual([roof])
    expect(taggings).toHaveBeenCalledWith({
      include: { tag: true },
      orderBy: { tag: { name: 'asc' } },
    })
  })

  it('are empty when the record is gone', () => {
    expect(toTags(null)).toEqual([])
  })
})
