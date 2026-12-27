import { describe, expect, it, vi } from 'vitest'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
} from '../../test/helpers.ts'
import {
  DOCUMENT_MAX_BYTES,
  Document,
  assertNoDocuments,
  documentMutations,
  documentQueries,
  safeFileName,
  withStatus,
} from './documents.ts'
import type { PrismaClient } from '../../generated/prisma/client.ts'

const documentOrder = [{ namespacePrefix: 'asc' }, { sortOrder: 'asc' }, { title: 'asc' }]
const doc = (namespacePrefix: string, title: string) => ({ id: title, namespacePrefix, title })
const newDocument = {
  namespacePrefix: 'bylaws',
  kind: 'LINK',
  title: 'Bylaws',
  url: 'https://example.com/b.pdf',
}
const stored = {
  id: 'd1',
  url: '/files/bylaws/b.pdf',
  resourceType: null,
  resourceId: null,
  archivedAt: null,
  type: 'OFFICIAL',
}
const live = { deletedAt: null }
const notArchived = { archivedAt: null }

/** A fake database in which document d1 (and its section s1) exist and aren't deleted. */
function liveDb(document: object = {}) {
  const prisma = mockPrisma()
  prisma.document.findFirst.mockResolvedValue({ ...stored, ...document })
  prisma.documentSection.findFirst.mockResolvedValue({ id: 's1' })
  return prisma
}

describe('documents query', () => {
  it('lists only generic documents', async () => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([])
    await run(documentQueries.documents, {}, {}, mockContext(prisma))
    expect(prisma.document.findMany).toHaveBeenCalledWith({
      where: { resourceType: null, ...live, ...notArchived },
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
        ...live,
        ...notArchived,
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

  it('document finds any document by id that is not deleted, archived ones included', async () => {
    const prisma = mockPrisma()
    await run(documentQueries.document, {}, { id: 'd1' }, mockContext(prisma))
    expect(prisma.document.findFirst).toHaveBeenCalledWith({ where: { id: 'd1', ...live } })
  })

  it.each([
    ['ARCHIVED', { archivedAt: { not: null } }],
    ['ALL', {}],
  ])('filterByStatus %s', async (filterByStatus, where) => {
    const prisma = mockPrisma()
    prisma.document.findMany.mockResolvedValue([])
    await run(documentQueries.documents, {}, { filterByStatus }, mockContext(prisma))
    expect(prisma.document.findMany).toHaveBeenCalledWith({
      where: { resourceType: null, ...live, ...where },
      orderBy: documentOrder,
    })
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

describe('resourceDocuments', () => {
  it("lists one resource's documents, optionally of one type", async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    const args = { resourceType: 'COMMITTEE', resourceId: 'c1' }
    await run(documentQueries.resourceDocuments, {}, { ...args, type: 'MINUTE' }, context)
    expect(prisma.document.findMany).toHaveBeenLastCalledWith({
      where: { ...args, type: 'MINUTE', ...live, ...notArchived },
      orderBy: documentOrder,
    })
    await run(documentQueries.resourceDocuments, {}, { ...args, filterByStatus: 'ALL' }, context)
    expect(prisma.document.findMany).toHaveBeenLastCalledWith({
      where: { ...args, type: undefined, ...live },
      orderBy: documentOrder,
    })
  })

  it('creates a document with its type', async () => {
    const prisma = mockPrisma()
    await run(
      documentMutations.createDocument,
      {},
      { input: { ...newDocument, type: 'OFFICIAL' } },
      mockContext(prisma),
    )
    expect(prisma.document.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'OFFICIAL' }) as object,
    })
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
    ['BUILDING', 'building'],
    ['COMMITTEE', 'committee'],
    ['PROJECT', 'project'],
    ['VENDOR', 'vendor'],
    ['TRANSACTION_GROUP', 'transactionGroup'],
    ['TRANSACTION', 'transaction'],
  ] as const)('checks that the %s exists', async (resourceType, model) => {
    const prisma = mockPrisma()
    prisma[model].findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'r1' })
    const input = { ...newDocument, resourceType, resourceId: 'r1' }
    await expectGraphQLError(
      run(documentMutations.createDocument, {}, { input }, mockContext(prisma)),
      'BAD_USER_INPUT',
      `No ${resourceType.toLowerCase().replace('_', ' ')} with id r1.`,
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
    const prisma = liveDb()
    await run(
      documentMutations.updateDocument,
      {},
      { id: 'd1', input: { title: 'New', description: null } },
      mockContext(prisma),
    )
    expect(prisma.document.findFirst).toHaveBeenCalledWith({ where: { id: 'd1', ...live } })
    expect(prisma.unit.findUnique).not.toHaveBeenCalled()
    expect(prisma.document.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: {
        namespacePrefix: undefined,
        kind: undefined,
        type: undefined,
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
    const prisma = liveDb()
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
      const prisma = liveDb()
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
    const prisma = liveDb({ resourceType: 'UNIT', resourceId: 'u1' })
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
    const prisma = liveDb({ resourceType: 'UNIT', resourceId: 'u1' })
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
    const prisma = liveDb({ resourceType: 'UNIT', resourceId: 'u1' })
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
  it('deleteDocument marks it deleted and removes its tags: the row, its sections and its file stay', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-03-15T15:30:00.000Z'))
    const prisma = liveDb()
    await run(documentMutations.deleteDocument, {}, { id: 'd1' }, mockContext(prisma))
    expect(prisma.document.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { deletedAt: new Date('2027-03-15T15:30:00.000Z'), taggings: { deleteMany: {} } },
    })
    expect(prisma.document.delete).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('addDocumentSection stores the section', async () => {
    const prisma = liveDb()
    const input = { documentId: 'd1', label: '§ 1', title: 'One', url: 'https://example.com/1' }
    await run(documentMutations.addDocumentSection, {}, { input }, mockContext(prisma))
    expect(prisma.documentSection.create).toHaveBeenCalledWith({
      data: { ...input, sortOrder: undefined },
    })
  })

  it('updateDocumentSection changes only what is sent', async () => {
    const prisma = liveDb()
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
      const prisma = liveDb()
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
    const prisma = liveDb()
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

  it('building and committee load only for their own resource type', async () => {
    const prisma = mockPrisma()
    const buildingDoc = { resourceType: 'BUILDING', resourceId: 'b1' }
    const committeeDoc = { resourceType: 'COMMITTEE', resourceId: 'c1' }
    await run(Document.building, buildingDoc, {}, mockContext(prisma))
    await expect(run(Document.committee, buildingDoc, {}, mockContext(prisma))).resolves.toBeNull()
    await run(Document.committee, committeeDoc, {}, mockContext(prisma))
    await expect(run(Document.building, committeeDoc, {}, mockContext(prisma))).resolves.toBeNull()
    expect(prisma.building.findUnique).toHaveBeenCalledExactlyOnceWith({ where: { id: 'b1' } })
    expect(prisma.committee.findUnique).toHaveBeenCalledExactlyOnceWith({ where: { id: 'c1' } })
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

describe('deleted documents look like they never existed', () => {
  it.each([
    ['updateDocument', { id: 'd1', input: { title: 'x' } }],
    ['deleteDocument', { id: 'd1' }],
    ['archiveDocument', { id: 'd1' }],
    ['unarchiveDocument', { id: 'd1' }],
    ['addDocumentSection', { input: { documentId: 'd1', label: '1', title: 't', url: 'u' } }],
  ] as const)('%s answers NOT_FOUND', async (mutation, args) => {
    const prisma = mockPrisma()
    prisma.document.findFirst.mockResolvedValue(null)
    await expectGraphQLError(
      run(documentMutations[mutation], {}, args, mockContext(prisma)),
      'NOT_FOUND',
      'Record not found.',
    )
    expect(prisma.document.update).not.toHaveBeenCalled()
    expect(prisma.documentSection.create).not.toHaveBeenCalled()
  })

  it.each(['updateDocumentSection', 'removeDocumentSection'] as const)(
    '%s on a deleted document answers NOT_FOUND',
    async (mutation) => {
      const prisma = mockPrisma()
      prisma.documentSection.findFirst.mockResolvedValue(null)
      await expectGraphQLError(
        run(documentMutations[mutation], {}, { id: 's1', input: {} }, mockContext(prisma)),
        'NOT_FOUND',
      )
      expect(prisma.documentSection.findFirst).toHaveBeenCalledWith({
        where: { id: 's1', document: live },
        select: { id: true },
      })
    },
  )

  it('assertNoDocuments ignores deleted documents', async () => {
    const prisma = mockPrisma()
    prisma.document.count.mockResolvedValue(0)
    await assertNoDocuments(prisma as unknown as PrismaClient, 'UNIT', 'u1')
    expect(prisma.document.count).toHaveBeenCalledWith({
      where: { resourceType: 'UNIT', resourceId: 'u1', ...live },
    })
  })
})

describe('what a document belongs to', () => {
  it.each([
    ['UNIT', 'unit', 'unit'],
    ['PERSON', 'person', 'person'],
    ['BUILDING', 'building', 'building'],
    ['COMMITTEE', 'committee', 'committee'],
    ['PROJECT', 'project', 'project'],
    ['VENDOR', 'vendor', 'vendor'],
    ['TRANSACTION', 'transaction', 'transaction'],
    ['TRANSACTION_GROUP', 'transactionGroup', 'transactionGroup'],
  ] as const)('a %s document loads only its own record', async (resourceType, field, model) => {
    const prisma = mockPrisma()
    const owner = { id: 'r1' }
    prisma[model].findUnique.mockResolvedValue(owner)
    const document = { id: 'd1', resourceType, resourceId: 'r1' }
    const fields = [
      'unit',
      'person',
      'building',
      'committee',
      'project',
      'vendor',
      'transaction',
      'transactionGroup',
    ] as const
    for (const other of fields) {
      await expect(run(Document[other], document, {}, mockContext(prisma))).resolves.toBe(
        other === field ? owner : null,
      )
    }
    expect(prisma[model].findUnique).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ where: { id: 'r1' } }),
    )
  })
})

describe('archiving', () => {
  it('archiveDocument sets the date, keeps the first one, and refuses the future', async () => {
    const prisma = liveDb()
    const context = mockContext(prisma)
    const day = new Date('2026-01-05T00:00:00.000Z')
    await run(documentMutations.archiveDocument, {}, { id: 'd1', archivedAt: day }, context)
    expect(prisma.document.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { archivedAt: day },
    })
    prisma.document.findFirst.mockResolvedValue({ ...stored, archivedAt: day })
    await expect(
      run(documentMutations.archiveDocument, {}, { id: 'd1' }, context),
    ).resolves.toMatchObject({ archivedAt: day })
    expect(prisma.document.update).toHaveBeenCalledOnce()
    await expectGraphQLError(
      run(
        documentMutations.archiveDocument,
        {},
        { id: 'd1', archivedAt: new Date(Date.now() + 86_400_000) },
        context,
      ),
      'BAD_USER_INPUT',
    )
  })

  it('unarchiveDocument clears the date', async () => {
    const prisma = liveDb({ archivedAt: new Date() })
    await run(documentMutations.unarchiveDocument, {}, { id: 'd1' }, mockContext(prisma))
    expect(prisma.document.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { archivedAt: null },
    })
  })

  it('withStatus filters loaded documents by archive status and type', () => {
    const docs = [
      { id: 'a', archivedAt: null, type: 'MINUTE' },
      { id: 'b', archivedAt: new Date(), type: 'MINUTE' },
      { id: 'c', archivedAt: null, type: 'GENERAL' },
    ] as const
    const ids = (list: readonly { id: string }[]) => list.map((document) => document.id)
    expect(ids(withStatus([...docs], undefined))).toEqual(['a', 'c'])
    expect(ids(withStatus([...docs], 'ARCHIVED'))).toEqual(['b'])
    expect(ids(withStatus([...docs], 'ALL', 'MINUTE'))).toEqual(['a', 'b'])
  })
})

describe('uploads', () => {
  const uuidPath = /^\/files\/documents\/[0-9a-f-]{36}\//
  const storage = (exists = true) => ({
    createUpload: vi.fn().mockResolvedValue({
      url: 'https://bucket.s3.amazonaws.com/',
      fields: { key: 'k', Policy: 'p' },
      expiresAt: new Date('2027-03-15T15:45:00.000Z'),
    }),
    exists: vi.fn().mockResolvedValue(exists),
    remove: vi.fn(),
  })
  const upload = (input: object, fileStorage: ReturnType<typeof storage> | null = storage()) =>
    run(
      documentMutations.createDocumentUpload,
      {},
      {
        input: {
          fileName: 'minutes.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1000,
          ...input,
        },
      },
      mockContext(mockPrisma(), { fileStorage }),
    )

  it('allows any file type, limited to the declared size, for 15 minutes', async () => {
    const fileStorage = storage()
    const result = (await upload({ contentType: 'Application/Vnd.MS-Excel' }, fileStorage)) as {
      filePath: string
      fields: unknown
    }
    expect(result.filePath).toMatch(uuidPath)
    expect(result.filePath).toMatch(/\/minutes\.pdf$/)
    expect(result.fields).toEqual([
      { name: 'key', value: 'k' },
      { name: 'Policy', value: 'p' },
    ])
    expect(fileStorage.createUpload).toHaveBeenCalledWith({
      path: result.filePath.slice('/files/'.length),
      contentType: 'application/vnd.ms-excel',
      maxBytes: 1000,
      expiresInSeconds: 900,
    })
  })

  it('an empty or missing type becomes application/octet-stream', async () => {
    const fileStorage = storage()
    await upload({ contentType: '' }, fileStorage)
    await upload({ contentType: undefined }, fileStorage)
    for (const [call] of fileStorage.createUpload.mock.calls as [{ contentType: string }][]) {
      expect(call.contentType).toBe('application/octet-stream')
    }
  })

  it.each([
    ['over 25 MB', { sizeBytes: DOCUMENT_MAX_BYTES + 1 }, /25 MB/],
    ['an empty file', { sizeBytes: 0 }, /at least 1/],
    ['a malformed type', { contentType: 'pdf' }, /type\/subtype/],
  ])('refuses %s', async (_name, input, message) => {
    await expectGraphQLError(upload(input), 'BAD_USER_INPUT', message)
  })

  it('needs S3 storage', async () => {
    await expectGraphQLError(upload({}, null), 'BAD_USER_INPUT', /FILES_STORAGE=s3/)
  })

  it.each([
    ['2027-01 Minutes (final).pdf', '2027-01-Minutes-final.pdf'],
    ['C:\\Users\\me\\report.docx', 'report.docx'],
    ['../../etc/passwd', 'passwd'],
    ['.hidden', 'hidden'],
    ['résumé.pdf', 'resume.pdf'],
    ['***', 'file'],
  ])('safeFileName("%s") is "%s"', (name, expected) => {
    expect(safeFileName(name)).toBe(expected)
  })
})

describe('stored files on save', () => {
  const filePath = '/files/documents/0b6f4f43-3b0e-4f4e-9c1d-1f2a3b4c5d6e/minutes.pdf'
  const fileStorage = (exists: boolean) => ({
    createUpload: vi.fn(),
    exists: vi.fn().mockResolvedValue(exists),
    remove: vi.fn(),
  })

  it('createDocument accepts an uploaded file that exists', async () => {
    const prisma = mockPrisma()
    const storage = fileStorage(true)
    await run(
      documentMutations.createDocument,
      {},
      { input: { ...newDocument, kind: 'FILE', url: filePath } },
      mockContext(prisma, { fileStorage: storage }),
    )
    expect(storage.exists).toHaveBeenCalledWith(filePath.slice('/files/'.length))
    expect(prisma.document.create).toHaveBeenCalledOnce()
  })

  it.each([
    ['a file that was never uploaded', filePath, true, /not been uploaded/],
    [
      'any other /files/ path',
      '/files/bylaws/rules.pdf',
      false,
      /filePath from createDocumentUpload/,
    ],
  ])('createDocument refuses %s', async (_name, url, missing, message) => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        documentMutations.createDocument,
        {},
        { input: { ...newDocument, kind: 'FILE', url } },
        mockContext(prisma, { fileStorage: fileStorage(!missing) }),
      ),
      'BAD_USER_INPUT',
      message,
    )
    expect(prisma.document.create).not.toHaveBeenCalled()
  })

  it('updateDocument checks a new file, keeps the old one, and skips an unchanged url', async () => {
    const prisma = liveDb()
    const storage = fileStorage(true)
    const context = mockContext(prisma, { fileStorage: storage })
    await run(
      documentMutations.updateDocument,
      {},
      { id: 'd1', input: { url: stored.url } },
      context,
    )
    expect(storage.exists).not.toHaveBeenCalled()
    await run(documentMutations.updateDocument, {}, { id: 'd1', input: { url: filePath } }, context)
    expect(storage.exists).toHaveBeenCalledOnce()
    expect(storage.remove).not.toHaveBeenCalled()
  })
})
