import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FileStorage } from '../../fileStore.ts'
import {
  expectGraphQLError,
  mockContext,
  mockPrisma,
  mockRelation,
  run,
} from '../../test/helpers.ts'
import { PHOTO_MAX_BYTES, Person, personMutations, personQueries } from './people.ts'

const photoPath = '/files/avatars/p1/0b6f0c2e-3c1a-4a51-9d0e-7a1d2f3b4c5d.webp'
const otherPhoto = '/files/avatars/p1/1c7a1d3f-4d2b-4b62-8e1f-8b2e3a4c5d6e.webp'

function fakeStorage(exists = true) {
  return {
    createUpload: vi.fn().mockResolvedValue({
      url: 'https://bucket.s3.amazonaws.com/',
      fields: { key: 'files/x', Policy: 'p' },
      expiresAt: new Date('2027-01-01T00:05:00Z'),
    }),
    exists: vi.fn().mockResolvedValue(exists),
    remove: vi.fn().mockResolvedValue(undefined),
  } satisfies FileStorage
}

afterEach(() => {
  vi.useRealTimers()
})

describe('person queries', () => {
  it.each([
    [undefined, { archivedAt: null }],
    ['ACTIVE', { archivedAt: null }],
    ['ARCHIVED', { archivedAt: { not: null } }],
    ['ALL', {}],
  ])('people(filterByStatus: %s) filters in the query, ordered by name', async (status, where) => {
    const prisma = mockPrisma()
    prisma.person.findMany.mockResolvedValue([])
    await run(personQueries.people, {}, { filterByStatus: status }, mockContext(prisma))
    expect(prisma.person.findMany).toHaveBeenCalledWith({ where, orderBy: { name: 'asc' } })
  })

  it('person finds one by id', async () => {
    const prisma = mockPrisma()
    prisma.person.findUnique.mockResolvedValue({ id: 'p1' })
    await expect(run(personQueries.person, {}, { id: 'p1' }, mockContext(prisma))).resolves.toEqual(
      {
        id: 'p1',
      },
    )
  })
})

describe('person mutations', () => {
  it('createPerson stores the input', async () => {
    const prisma = mockPrisma()
    const input = { name: 'Jane Doe', email: 'jane@example.com' }
    await run(personMutations.createPerson, {}, { input }, mockContext(prisma))
    expect(prisma.person.create).toHaveBeenCalledWith({ data: input })
  })

  it('updatePerson lets optional fields be cleared', async () => {
    const prisma = mockPrisma()
    prisma.person.update.mockResolvedValue({ id: 'p1', photoUrl: null })
    await run(
      personMutations.updatePerson,
      {},
      { id: 'p1', input: { phone: null } },
      mockContext(prisma),
    )
    expect(prisma.person.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { name: undefined, email: undefined, phone: null, photoUrl: undefined },
    })
  })

  it('updatePerson rejects a null name', async () => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        personMutations.updatePerson,
        {},
        { id: 'p1', input: { name: null } },
        mockContext(prisma),
      ),
      'BAD_USER_INPUT',
      'name cannot be null.',
    )
  })

  it('deletePerson is a CONFLICT while the person has documents', async () => {
    const prisma = mockPrisma()
    prisma.document.count.mockResolvedValue(2)
    await expectGraphQLError(
      run(personMutations.deletePerson, {}, { id: 'p1' }, mockContext(prisma)),
      'CONFLICT',
    )
    expect(prisma.document.count).toHaveBeenCalledWith({
      where: { resourceType: 'PERSON', resourceId: 'p1', deletedAt: null },
    })
    expect(prisma.person.delete).not.toHaveBeenCalled()
  })

  it('deletePerson deletes when the person has no documents, and their photo', async () => {
    const prisma = mockPrisma()
    const fileStorage = fakeStorage()
    prisma.document.count.mockResolvedValue(0)
    prisma.person.delete.mockResolvedValue({ id: 'p1', photoUrl: photoPath })
    await expect(
      run(personMutations.deletePerson, {}, { id: 'p1' }, mockContext(prisma, { fileStorage })),
    ).resolves.toEqual({ id: 'p1', photoUrl: photoPath })
    expect(fileStorage.remove).toHaveBeenCalledWith(photoPath.slice('/files/'.length))
  })
})

describe('person photos', () => {
  it('createPersonPhotoUpload gives a 5-minute, 2 MB permission for one key of that person', async () => {
    const prisma = mockPrisma()
    const fileStorage = fakeStorage()
    prisma.person.findUnique.mockResolvedValue({ id: 'p1' })
    const upload = (await run(
      personMutations.createPersonPhotoUpload,
      {},
      { personId: 'p1', contentType: 'image/webp' },
      mockContext(prisma, { fileStorage }),
    )) as { photoPath: string }
    expect(upload).toMatchObject({
      url: 'https://bucket.s3.amazonaws.com/',
      fields: [
        { name: 'key', value: 'files/x' },
        { name: 'Policy', value: 'p' },
      ],
    })
    expect(upload.photoPath).toMatch(/^\/files\/avatars\/p1\/[0-9a-f-]{36}\.webp$/)
    expect(fileStorage.createUpload).toHaveBeenCalledWith({
      path: upload.photoPath.slice('/files/'.length),
      contentType: 'image/webp',
      maxBytes: PHOTO_MAX_BYTES,
      expiresInSeconds: 300,
    })
  })

  it('createPersonPhotoUpload rejects other types, an unknown person, and no S3', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma, { fileStorage: fakeStorage() })
    const upload = (contentType: string, ctx = context) =>
      run(personMutations.createPersonPhotoUpload, {}, { personId: 'p1', contentType }, ctx)
    await expectGraphQLError(upload('image/gif'), 'BAD_USER_INPUT', /contentType/)
    prisma.person.findUnique.mockResolvedValue(null)
    await expectGraphQLError(upload('image/png'), 'BAD_USER_INPUT', /no person/)
    await expectGraphQLError(
      upload('image/png', mockContext(prisma)),
      'BAD_USER_INPUT',
      /FILES_STORAGE=s3/,
    )
  })

  it('updatePerson saves an uploaded photo and deletes the one it replaces', async () => {
    const prisma = mockPrisma()
    const fileStorage = fakeStorage()
    prisma.person.findUnique.mockResolvedValue({ photoUrl: otherPhoto })
    prisma.person.update.mockResolvedValue({ id: 'p1', photoUrl: photoPath })
    await run(
      personMutations.updatePerson,
      {},
      { id: 'p1', input: { photoUrl: photoPath } },
      mockContext(prisma, { fileStorage }),
    )
    expect(fileStorage.exists).toHaveBeenCalledWith(photoPath.slice('/files/'.length))
    expect(fileStorage.remove).toHaveBeenCalledWith(otherPhoto.slice('/files/'.length))
  })

  it.each([
    ["another person's photo", '/files/avatars/p2/0b6f0c2e-3c1a-4a51-9d0e-7a1d2f3b4c5d.webp', true],
    ['a non-photo file', '/files/bylaws/rules.pdf', true],
    ['a photo that was never uploaded', photoPath, false],
    ['a plain http URL', 'http://example.com/me.jpg', true],
  ])('updatePerson rejects %s', async (_case, photoUrl, exists) => {
    const prisma = mockPrisma()
    await expectGraphQLError(
      run(
        personMutations.updatePerson,
        {},
        { id: 'p1', input: { photoUrl } },
        mockContext(prisma, { fileStorage: fakeStorage(exists) }),
      ),
      'BAD_USER_INPUT',
    )
    expect(prisma.person.update).not.toHaveBeenCalled()
  })
})

describe('savePerson', () => {
  const save = (prisma: ReturnType<typeof mockPrisma>, input: Record<string, unknown>) =>
    run(personMutations.savePerson, {}, { input }, mockContext(prisma))

  it('creates the person and adds unit links in one transaction', async () => {
    const prisma = mockPrisma()
    prisma.person.create.mockResolvedValue({ id: 'new', photoUrl: null })
    prisma.unit.findMany.mockResolvedValue([{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }])
    prisma.unitOwner.findMany.mockResolvedValue([])
    prisma.unitResident.findMany.mockResolvedValue([])
    await save(prisma, {
      name: '  Ana Ruiz ',
      phone: '555',
      units: [
        { unitId: 'u1', relation: 'OWNER_RESIDENT', since: new Date('2020-01-01') },
        { unitId: 'u2', relation: 'OWNER' },
        { unitId: 'u3', relation: 'TENANT' },
      ],
    })
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prisma.person.create).toHaveBeenCalledWith({
      data: { name: 'Ana Ruiz', email: undefined, phone: '555', photoUrl: undefined },
    })
    expect(prisma.unitOwner.createMany).toHaveBeenCalledWith({
      data: [
        { personId: 'new', unitId: 'u1', ownerSince: new Date('2020-01-01') },
        { personId: 'new', unitId: 'u2', ownerSince: null },
      ],
    })
    expect(prisma.unitResident.createMany).toHaveBeenCalledWith({
      data: [
        { personId: 'new', unitId: 'u1', residentSince: new Date('2020-01-01'), type: 'OWNER' },
        { personId: 'new', unitId: 'u3', residentSince: null, type: 'TENANT' },
      ],
    })
  })

  it('updates only what is sent and skips units the person is already linked to', async () => {
    const prisma = mockPrisma()
    prisma.person.findUnique.mockResolvedValue({ photoUrl: null, archivedAt: null })
    prisma.person.update.mockResolvedValue({ id: 'p1', photoUrl: null })
    prisma.unit.findMany.mockResolvedValue([{ id: 'u1' }, { id: 'u2' }])
    prisma.unitOwner.findMany.mockResolvedValue([{ unitId: 'u1' }])
    prisma.unitResident.findMany.mockResolvedValue([])
    await save(prisma, {
      id: 'p1',
      email: null,
      units: [
        { unitId: 'u1', relation: 'TENANT' },
        { unitId: 'u2', relation: 'OTHER' },
      ],
    })
    expect(prisma.person.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { name: undefined, email: null, phone: undefined, photoUrl: undefined },
    })
    expect(prisma.unitOwner.createMany).not.toHaveBeenCalled()
    expect(prisma.unitResident.createMany).toHaveBeenCalledWith({
      data: [{ personId: 'p1', unitId: 'u2', residentSince: null, type: 'OTHER' }],
    })
  })

  it.each([
    ['a missing name on create', null, { units: [] }, /name is required/],
    ['an unknown id', null, { id: 'p9', name: 'X' }, /no person/],
    [
      'units for an archived person',
      { photoUrl: null, archivedAt: new Date() },
      { id: 'p1', units: [{ unitId: 'u1', relation: 'OTHER' }] },
      /archived/,
    ],
    [
      'a unit listed twice',
      { photoUrl: null, archivedAt: null },
      {
        id: 'p1',
        units: [
          { unitId: 'u1', relation: 'OTHER' },
          { unitId: 'u1', relation: 'OWNER' },
        ],
      },
      /only once/,
    ],
    [
      'an unknown unit',
      { photoUrl: null, archivedAt: null },
      { id: 'p1', units: [{ unitId: 'u404', relation: 'OTHER' }] },
      /does not exist/,
    ],
  ])('rejects %s and adds nothing', async (_case, existing, input, message) => {
    const prisma = mockPrisma()
    prisma.person.findUnique.mockResolvedValue(existing)
    prisma.person.update.mockResolvedValue({ id: 'p1', photoUrl: null })
    prisma.unit.findMany.mockResolvedValue([])
    await expectGraphQLError(save(prisma, input), 'BAD_USER_INPUT', message)
    expect(prisma.person.create).not.toHaveBeenCalled()
    expect(prisma.unitOwner.createMany).not.toHaveBeenCalled()
    expect(prisma.unitResident.createMany).not.toHaveBeenCalled()
  })
})

describe('archivePerson and unarchivePerson', () => {
  it('archives now by default, at a given past time, and keeps the first date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'))
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    prisma.person.findUnique.mockResolvedValue({ id: 'p1', archivedAt: null })
    await run(personMutations.archivePerson, {}, { id: 'p1' }, context)
    expect(prisma.person.update).toHaveBeenLastCalledWith({
      where: { id: 'p1' },
      data: { archivedAt: new Date('2027-01-01T12:00:00Z') },
    })
    const leftOn = new Date('2026-06-30T00:00:00Z')
    await run(personMutations.archivePerson, {}, { id: 'p1', archivedAt: leftOn }, context)
    expect(prisma.person.update).toHaveBeenLastCalledWith({
      where: { id: 'p1' },
      data: { archivedAt: leftOn },
    })

    const archived = { id: 'p1', archivedAt: leftOn }
    prisma.person.findUnique.mockResolvedValue(archived)
    prisma.person.update.mockClear()
    await expect(run(personMutations.archivePerson, {}, { id: 'p1' }, context)).resolves.toBe(
      archived,
    )
    expect(prisma.person.update).not.toHaveBeenCalled()
  })

  it('archivePerson rejects a future date and an unknown person', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    await expectGraphQLError(
      run(
        personMutations.archivePerson,
        {},
        { id: 'p1', archivedAt: new Date(Date.now() + 60_000) },
        context,
      ),
      'BAD_USER_INPUT',
      /future/,
    )
    prisma.person.findUnique.mockResolvedValue(null)
    await expectGraphQLError(
      run(personMutations.archivePerson, {}, { id: 'p1' }, context),
      'BAD_USER_INPUT',
    )
  })

  it('unarchivePerson clears archivedAt; an unknown person is rejected', async () => {
    const prisma = mockPrisma()
    const context = mockContext(prisma)
    prisma.person.findUnique.mockResolvedValue({ id: 'p1' })
    await run(personMutations.unarchivePerson, {}, { id: 'p1' }, context)
    expect(prisma.person.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { archivedAt: null },
    })
    prisma.person.findUnique.mockResolvedValue(null)
    await expectGraphQLError(
      run(personMutations.unarchivePerson, {}, { id: 'p1' }, context),
      'BAD_USER_INPUT',
    )
  })
})

describe('Person fields', () => {
  it('photoUrl is a full URL for stored photos and unchanged otherwise', async () => {
    const context = mockContext(mockPrisma())
    await expect(run(Person.photoUrl, { photoUrl: photoPath }, {}, context)).resolves.toBe(
      `http://api.test${photoPath}`,
    )
    await expect(
      run(Person.photoUrl, { photoUrl: 'https://cdn.example/me.jpg' }, {}, context),
    ).resolves.toBe('https://cdn.example/me.jpg')
    await expect(run(Person.photoUrl, { photoUrl: null }, {}, context)).resolves.toBeNull()
  })

  it('user is the account linked to the person', async () => {
    const prisma = mockPrisma()
    await run(Person.user, { id: 'p1' }, {}, mockContext(prisma))
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { personId: 'p1' } })
  })

  it('ownerships and residences load through the relation, oldest first', async () => {
    const prisma = mockPrisma()
    const ownerships = mockRelation(prisma.person, 'ownerships', [{ id: 'o1' }])
    await expect(run(Person.ownerships, { id: 'p1' }, {}, mockContext(prisma))).resolves.toEqual([
      { id: 'o1' },
    ])
    expect(prisma.person.findUnique).toHaveBeenCalledWith({ where: { id: 'p1' } })
    expect(ownerships).toHaveBeenCalledWith({ orderBy: { ownerSince: 'asc' } })

    const residences = mockRelation(prisma.person, 'residences', null)
    await expect(run(Person.residences, { id: 'p1' }, {}, mockContext(prisma))).resolves.toEqual([])
    expect(residences).toHaveBeenCalledWith({ orderBy: { residentSince: 'asc' } })
  })

  it("documents come from the request's batch loader", async () => {
    const documentsByResource = vi.fn().mockResolvedValue([{ id: 'd1' }])
    const context = mockContext(mockPrisma(), { documentsByResource })
    await expect(run(Person.documents, { id: 'p1' }, {}, context)).resolves.toEqual([{ id: 'd1' }])
    expect(documentsByResource).toHaveBeenCalledWith('PERSON', 'p1')
  })
})
