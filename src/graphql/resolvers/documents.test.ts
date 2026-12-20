import { describe, expect, it } from 'vitest'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
} from '../../test/helpers.ts'
import { Document, assertNoDocuments, documentMutations, documentQueries } from './documents.ts'
import type { PrismaClient } from '../../generated/prisma/client.ts'

const documentOrder = [{ namespacePrefix: 'asc' }, { sortOrder: 'asc' }, { title: 'asc' }]
const doc = (namespacePrefix: string, title: string) => ({ id: title, namespacePrefix, title })
const newDocument = { namespacePrefix: 'bylaws', kind: 'FILE', title: 'Bylaws', url: '/b.pdf' }

describe('documents query', () => {
  it('lists only generic documents', async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([])
    await run(documentQueries.documents, {}, {}, mockContext(prisma))
    expect(prisma.document.findMany).toHaveBeenCalledWith({
      where: { resourceType: null },
      orderBy: documentOrder,
    })
  })

  it('limits to a path and the paths below it, as an index-friendly range', async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([])
    await run(documentQueries.documents, {}, { namespacePrefix: 'bylaws' }, mockContext(prisma))
    expect(prisma.document.findMany).toHaveBeenCalledWith({
      where: {
        resourceType: null,
        OR: [{ namespacePrefix: 'bylaws' }, { namespacePrefix: { gte: 'bylaws/', lt: 'bylaws0' } }],
      },
      orderBy: documentOrder,
    })
  })

  it.each(['Bylaws', 'bylaws/', '/bylaws', 'by laws', 'bylaws//x', 'bylaws_x', 'bylaws-'])(
    'rejects the path "%s"',
    async (namespacePrefix) => {
      const prisma = mockPrisma()
      await expectGraphQLError(
        run(documentQueries.documents, {}, { namespacePrefix }, mockContext(prisma)),
        'BAD_USER_INPUT',
        /not a valid path/,
      )
      expect(prisma.document.findMany).not.toHaveBeenCalled()
    },
  )

  it('document finds any document by id', async () => {
    const prisma = mockPrisma()
    await run(documentQueries.document, {}, { id: 'd1' }, mockContext(prisma))
    expect(prisma.document.findUnique).toHaveBeenCalledWith({ where: { id: 'd1' } })
  })
})

describe('documentFolders', () => {
  it('groups documents by path and names folders after the last segment', async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([
      doc('bylaws', 'Declaration'),
      doc('bylaws', 'Bylaws'),
      doc('bylaws/amendments', '2025 Amendment'),
      doc('sublease-template', 'Addendum'),
    ])
    await expect(
      run(documentQueries.documentFolders, {}, {}, mockContext(prisma)),
    ).resolves.toEqual([
      {
        path: 'bylaws',
        name: 'Bylaws',
        documents: [doc('bylaws', 'Declaration'), doc('bylaws', 'Bylaws')],
      },
      {
        path: 'bylaws/amendments',
        name: 'Amendments',
        documents: [doc('bylaws/amendments', '2025 Amendment')],
      },
      {
        path: 'sublease-template',
        name: 'Sublease Template',
        documents: [doc('sublease-template', 'Addendum')],
      },
    ])
  })
})

describe('createDocument', () => {
  it('creates a generic document without checking any resource', async () => {
    const prisma = mockPrisma()
    await run(documentMutations.createDocument, {}, { input: newDocument }, mockContext(prisma))
    expect(prisma.unit.findUnique).not.toHaveBeenCalled()
    expect(prisma.document.create).toHaveBeenCalledWith({
      data: { ...newDocument, sortOrder: undefined, sections: undefined },
    })
  })

  it('rejects an invalid path', async () => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        documentMutations.createDocument,
        {},
        { input: { ...newDocument, namespacePrefix: 'Bylaws' } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
    )
    expect(prisma.document.create).not.toHaveBeenCalled()
  })

  it.each([
    ['resourceType only', { resourceType: 'UNIT' }],
    ['resourceId only', { resourceId: 'u1' }],
  ])('rejects %s', async (_case, resource) => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        documentMutations.createDocument,
        {},
        { input: { ...newDocument, ...resource } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
      'Give both resourceType and resourceId, or neither.',
    )
  })

  it.each([
    ['UNIT', 'unit'],
    ['PERSON', 'person'],
  ] as const)('checks that the %s exists', async (resourceType, model) => {
    const prisma = mockPrisma()
    prisma[model].findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'r1' })
    const input = { ...newDocument, resourceType, resourceId: 'r1' }
    await expectGraphQLError(
      run(documentMutations.createDocument, {}, { input }, mockContext(prisma)),
      'BAD_USER_INPUT',
      `No ${model} with id r1.`,
    )
    await run(documentMutations.createDocument, {}, { input }, mockContext(prisma))
    expect(prisma[model].findUnique).toHaveBeenCalledWith({
      where: { id: 'r1' },
      select: { id: true },
    })
    expect(prisma.document.create).toHaveBeenCalledOnce()
  })

  it('creates sections with the document, numbering them in list order', async () => {
    const prisma = mockPrisma()
    const sections = [
      { label: '§ 1', title: 'One', url: 'https://example.com/1' },
      { label: '§ 2', title: 'Two', url: 'https://example.com/2', sortOrder: 9 },
    ]
    await run(
      documentMutations.createDocument,
      {},
      { input: { ...newDocument, sortOrder: 3, sections } },
      mockContext(prisma),
    )
    expect(prisma.document.create).toHaveBeenCalledWith({
      data: {
        ...newDocument,
        sortOrder: 3,
        sections: {
          create: [
            { ...sections[0], sortOrder: 1 },
            { ...sections[1], sortOrder: 9 },
          ],
        },
      },
    })
  })
})

describe('updateDocument', () => {
  it('changes only what is sent, without loading the resource when it is not touched', async () => {
    const prisma = mockPrisma()
    await run(
      documentMutations.updateDocument,
      {},
      { id: 'd1', input: { title: 'New', description: null } },
      mockContext(prisma),
    )
    expect(prisma.document.findUniqueOrThrow).not.toHaveBeenCalled()
    expect(prisma.document.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: {
        namespacePrefix: undefined,
        kind: undefined,
        title: 'New',
        description: null,
        url: undefined,
        sortOrder: undefined,
        resourceType: undefined,
        resourceId: undefined,
      },
    })
  })

  it('checks a new path', async () => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        documentMutations.updateDocument,
        {},
        { id: 'd1', input: { namespacePrefix: 'Bad Path' } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
    )
  })

  it.each(['namespacePrefix', 'kind', 'title', 'url', 'sortOrder'])(
    'rejects a null %s',
    async (field) => {
      const prisma = mockPrisma()
      await expectGraphQLError(
        run(
          documentMutations.updateDocument,
          {},
          { id: 'd1', input: { [field]: null } },
          mockContext(prisma),
        ),
        'BAD_USER_INPUT',
        `${field} cannot be null.`,
      )
    },
  )

  it('combines a new resourceId with the stored resourceType', async () => {
    const prisma = mockPrisma()
    prisma.document.findUniqueOrThrow.mockResolvedValue({ resourceType: 'UNIT', resourceId: 'u1' })
    prisma.unit.findUnique.mockResolvedValue({ id: 'u2' })
    await run(
      documentMutations.updateDocument,
      {},
      { id: 'd1', input: { resourceId: 'u2' } },
      mockContext(prisma),
    )
    expect(prisma.unit.findUnique).toHaveBeenCalledWith({
      where: { id: 'u2' },
      select: { id: true },
    })
    expect(prisma.document.update).toHaveBeenCalledOnce()
  })

  it('rejects clearing only one of resourceType and resourceId', async () => {
    const prisma = mockPrisma()
    prisma.document.findUniqueOrThrow.mockResolvedValue({ resourceType: 'UNIT', resourceId: 'u1' })
    await expectGraphQLError(
      run(
        documentMutations.updateDocument,
        {},
        { id: 'd1', input: { resourceId: null } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
      'Give both resourceType and resourceId, or neither.',
    )
    expect(prisma.document.update).not.toHaveBeenCalled()
  })

  it('makes a document generic when both are cleared', async () => {
    const prisma = mockPrisma()
    prisma.document.findUniqueOrThrow.mockResolvedValue({ resourceType: 'UNIT', resourceId: 'u1' })
    await run(
      documentMutations.updateDocument,
      {},
      { id: 'd1', input: { resourceType: null, resourceId: null } },
      mockContext(prisma),
    )
    expect(prisma.unit.findUnique).not.toHaveBeenCalled()
    expect(prisma.document.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ resourceType: null, resourceId: null }) as unknown,
      }),
    )
  })
})

describe('deleteDocument and sections', () => {
  it('deleteDocument deletes by id', async () => {
    const prisma = mockPrisma()
    await run(documentMutations.deleteDocument, {}, { id: 'd1' }, mockContext(prisma))
    expect(prisma.document.delete).toHaveBeenCalledWith({ where: { id: 'd1' } })
  })

  it('addDocumentSection stores the section', async () => {
    const prisma = mockPrisma()
    const input = { documentId: 'd1', label: '§ 1', title: 'One', url: 'https://example.com/1' }
    await run(documentMutations.addDocumentSection, {}, { input }, mockContext(prisma))
    expect(prisma.documentSection.create).toHaveBeenCalledWith({
      data: { ...input, sortOrder: undefined },
    })
  })

  it('updateDocumentSection changes only what is sent', async () => {
    const prisma = mockPrisma()
    await run(
      documentMutations.updateDocumentSection,
      {},
      { id: 's1', input: { title: 'Renamed' } },
      mockContext(prisma),
    )
    expect(prisma.documentSection.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { label: undefined, title: 'Renamed', url: undefined, sortOrder: undefined },
    })
  })

  it.each(['label', 'title', 'url', 'sortOrder'])(
    'updateDocumentSection rejects a null %s',
    async (field) => {
      const prisma = mockPrisma()
      await expectGraphQLError(
        run(
          documentMutations.updateDocumentSection,
          {},
          { id: 's1', input: { [field]: null } },
          mockContext(prisma),
        ),
        'BAD_USER_INPUT',
      )
    },
  )

  it('removeDocumentSection deletes by id', async () => {
    const prisma = mockPrisma()
    await run(documentMutations.removeDocumentSection, {}, { id: 's1' }, mockContext(prisma))
    expect(prisma.documentSection.delete).toHaveBeenCalledWith({ where: { id: 's1' } })
  })
})

describe('Document fields', () => {
  it('folderName comes from the last path segment', async () => {
    const prisma = mockPrisma()
    await expect(
      run(
        Document.folderName,
        { namespacePrefix: 'florida-condo-statutes' },
        {},
        mockContext(prisma),
      ),
    ).resolves.toBe('Florida Condo Statutes')
    await expect(
      run(Document.folderName, { namespacePrefix: 'bylaws/amendments' }, {}, mockContext(prisma)),
    ).resolves.toBe('Amendments')
  })

  it('sections load in sortOrder', async () => {
    const prisma = mockPrisma()
    const sections = mockRelation(prisma.document, 'sections', [{ id: 's1' }])
    await expect(run(Document.sections, { id: 'd1' }, {}, mockContext(prisma))).resolves.toEqual([
      { id: 's1' },
    ])
    expect(sections).toHaveBeenCalledWith({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] })
  })

  it('unit and person load only for their own resource type', async () => {
    const prisma = mockPrisma()
    const unitDoc = { resourceType: 'UNIT', resourceId: 'u1' }
    const personDoc = { resourceType: 'PERSON', resourceId: 'p1' }
    await run(Document.unit, unitDoc, {}, mockContext(prisma))
    await expect(run(Document.person, unitDoc, {}, mockContext(prisma))).resolves.toBeNull()
    await run(Document.person, personDoc, {}, mockContext(prisma))
    await expect(run(Document.unit, personDoc, {}, mockContext(prisma))).resolves.toBeNull()
    expect(prisma.unit.findUnique).toHaveBeenCalledOnce()
    expect(prisma.unit.findUnique).toHaveBeenCalledWith({ where: { id: 'u1' } })
    expect(prisma.person.findUnique).toHaveBeenCalledOnce()
    expect(prisma.person.findUnique).toHaveBeenCalledWith({ where: { id: 'p1' } })
  })
})

describe('assertNoDocuments', () => {
  it('passes with no documents and is a CONFLICT otherwise', async () => {
    const prisma = mockPrisma()
    prisma.document.count.mockResolvedValueOnce(0).mockResolvedValueOnce(3)
    const client = prisma as unknown as PrismaClient
    await expect(assertNoDocuments(client, 'UNIT', 'u1')).resolves.toBeUndefined()
    await expectGraphQLError(
      assertNoDocuments(client, 'UNIT', 'u1'),
      'CONFLICT',
      /unit has documents/,
    )
  })
})
