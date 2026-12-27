import { describe, expect, it } from 'vitest'
import { expectGraphQLError, mockContext, mockPrisma, run } from '../../test/helpers.ts'
import { Note, noteMutations } from './notes.ts'

const admin = { id: 'u1', name: 'Ana', email: 'ana@example.com', isAdmin: true, personId: null }
const input = { notableType: 'PROJECT', notableId: 'pr1', body: ' Permit approved ' }

describe('addNote', () => {
  it('trims the text and makes the caller the author', async () => {
    const prisma = mockPrisma()
    prisma.project.count.mockResolvedValue(1)
    await run(noteMutations.addNote, {}, { input }, mockContext(prisma, { currentUser: admin }))
    expect(prisma.note.create).toHaveBeenCalledWith({
      data: { ...input, body: 'Permit approved', userId: 'u1' },
      include: { user: true },
    })
  })

  it.each([
    ['an empty text', { ...input, body: ' ' }, admin, 1, 'BAD_USER_INPUT'],
    ['a project that does not exist', input, admin, 0, 'BAD_USER_INPUT'],
    ['no signed-in user', input, null, 1, 'FORBIDDEN'],
  ])('rejects %s', async (_case, given, currentUser, projects, code) => {
    const prisma = mockPrisma()
    prisma.project.count.mockResolvedValue(projects)
    await expectGraphQLError(
      run(noteMutations.addNote, {}, { input: given }, mockContext(prisma, { currentUser })),
      code,
    )
    expect(prisma.note.create).not.toHaveBeenCalled()
  })
})

describe('updateNote and deleteNote', () => {
  it('updateNote changes only the text', async () => {
    const prisma = mockPrisma()
    await run(noteMutations.updateNote, {}, { id: 'n1', body: ' New ' }, mockContext(prisma))
    expect(prisma.note.update).toHaveBeenCalledWith({
      where: { id: 'n1' },
      data: { body: 'New' },
      include: { user: true },
    })
  })

  it('updateNote rejects an empty text', async () => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(noteMutations.updateNote, {}, { id: 'n1', body: '' }, mockContext(prisma)),
      'BAD_USER_INPUT',
    )
    expect(prisma.note.update).not.toHaveBeenCalled()
  })

  it('deleteNote deletes by id', async () => {
    const prisma = mockPrisma()
    await run(noteMutations.deleteNote, {}, { id: 'n1' }, mockContext(prisma))
    expect(prisma.note.delete).toHaveBeenCalledWith({
      where: { id: 'n1' },
      include: { user: true },
    })
  })
})

describe('Note.project', () => {
  it('loads the project it is on', async () => {
    const prisma = mockPrisma()
    await run(Note.project, { id: 'n1', ...input }, {}, mockContext(prisma))
    expect(prisma.project.findUnique).toHaveBeenCalledWith({ where: { id: 'pr1' } })
  })
})
