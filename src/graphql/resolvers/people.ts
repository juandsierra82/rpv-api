import { randomUUID } from 'node:crypto'
import type { FileStorage } from '../../fileStore.ts'
import { logError } from '../../logging/requestLogger.ts'
import type {
  MutationResolvers,
  PersonResolvers,
  QueryResolvers,
} from '../generated/resolvers-types.ts'
import { badUserInput, notNull } from '../errors.ts'
import { fileUrl } from '../fileUrl.ts'
import { assertNoDocuments, withStatus } from './documents.ts'
import { ownedUnitNumbers, personStatusWhere, residenceUnitNumbers } from './personFields.ts'
import { addUnitLinks } from './units.ts'
import { personCommitteeFields } from './committees.ts'
import { accessFields } from './invites.ts'

export const personQueries: QueryResolvers = {
  people: (_parent, { filterByStatus }, { prisma }) =>
    prisma.person.findMany({
      where: personStatusWhere(filterByStatus),
      orderBy: { name: 'asc' },
    }),
  person: (_parent, { id }, { prisma }) => prisma.person.findUnique({ where: { id } }),
}

/** Photo uploads: these types only, at most 2 MB, permission valid for 5 minutes. */
const PHOTO_TYPES: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
}
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024
const PHOTO_UPLOAD_SECONDS = 300

const FILES = '/files/'
/** Uploaded photos live at /files/avatars/<personId>/<uuid>.<ext>. */
const isUploadedPhotoOf = (photoUrl: string, personId: string) =>
  new RegExp(
    `^/files/avatars/${personId}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(webp|jpg|png)$`,
  ).test(photoUrl)

/** Rejects photo values updatePerson / createPerson shouldn't store (see UpdatePersonInput.photoUrl). */
async function checkPhotoUrl(
  photoUrl: string | null | undefined,
  personId: string | null,
  fileStorage: FileStorage | null,
) {
  if (photoUrl == null) return
  if (photoUrl.startsWith('https://')) return
  if (!personId || !isUploadedPhotoOf(photoUrl, personId)) {
    throw badUserInput(
      'photoUrl must be null, an https:// URL, or the photoPath createPersonPhotoUpload gave for this person.',
    )
  }
  if (!fileStorage) throw badUserInput('Photo uploads need the files in S3 (FILES_STORAGE=s3).')
  if (!(await fileStorage.exists(photoUrl.slice(FILES.length)))) {
    throw badUserInput("The photo hasn't been uploaded, or the upload didn't finish. Try again.")
  }
}

/** Deletes a replaced or removed uploaded photo. Failures are only logged: the change is saved. */
function removeOldPhoto(photoUrl: string | null, fileStorage: FileStorage | null) {
  if (!photoUrl?.startsWith('/files/avatars/') || !fileStorage) return
  fileStorage.remove(photoUrl.slice(FILES.length)).catch((error: unknown) => {
    logError(`Couldn't delete the old photo ${photoUrl}`, error)
  })
}

export const personMutations: MutationResolvers = {
  createPerson: async (_parent, { input }, { prisma, fileStorage }) => {
    await checkPhotoUrl(input.photoUrl, null, fileStorage)
    return prisma.person.create({ data: input })
  },
  updatePerson: async (_parent, { id, input }, { prisma, fileStorage }) => {
    let previousPhoto: string | null = null
    if (input.photoUrl !== undefined) {
      await checkPhotoUrl(input.photoUrl, id, fileStorage)
      previousPhoto =
        (await prisma.person.findUnique({ where: { id }, select: { photoUrl: true } }))?.photoUrl ??
        null
    }
    const person = await prisma.person.update({
      where: { id },
      data: {
        name: notNull(input.name, 'name'),
        email: input.email,
        phone: input.phone,
        photoUrl: input.photoUrl,
      },
    })
    if (previousPhoto !== person.photoUrl) removeOldPhoto(previousPhoto, fileStorage)
    return person
  },
  savePerson: async (_parent, { input }, { prisma, fileStorage }) => {
    const { id, units, ...info } = input
    if (info.photoUrl !== undefined) await checkPhotoUrl(info.photoUrl, id ?? null, fileStorage)

    const { person, previousPhoto } = await prisma.$transaction(async (tx) => {
      let saved
      let previous: string | null = null
      if (id == null) {
        const name = info.name?.trim()
        if (!name) throw badUserInput('name is required when creating a person.')
        saved = await tx.person.create({
          data: { name, email: info.email, phone: info.phone, photoUrl: info.photoUrl },
        })
      } else {
        const existing = await tx.person.findUnique({
          where: { id },
          select: { photoUrl: true, archivedAt: true },
        })
        if (!existing) throw badUserInput('There is no person with this id.')
        if (existing.archivedAt && units?.length) {
          throw badUserInput('This person is archived. Unarchive them before adding units.')
        }
        previous = existing.photoUrl
        saved = await tx.person.update({
          where: { id },
          data: {
            name: notNull(info.name, 'name'),
            email: info.email,
            phone: info.phone,
            photoUrl: info.photoUrl,
          },
        })
      }
      await addUnitLinks(tx, saved.id, units ?? [])
      return { person: saved, previousPhoto: previous }
    })

    // The old photo file goes only after the save is committed.
    if (previousPhoto !== person.photoUrl) removeOldPhoto(previousPhoto, fileStorage)
    return person
  },
  archivePerson: async (_parent, { id, archivedAt }, { prisma }) => {
    if (archivedAt && archivedAt.getTime() > Date.now()) {
      throw badUserInput('archivedAt cannot be in the future.')
    }
    const person = await prisma.person.findUnique({ where: { id } })
    if (!person) throw badUserInput('There is no person with this id.')
    if (person.archivedAt) return person
    return prisma.person.update({ where: { id }, data: { archivedAt: archivedAt ?? new Date() } })
  },
  unarchivePerson: async (_parent, { id }, { prisma }) => {
    const person = await prisma.person.findUnique({ where: { id }, select: { id: true } })
    if (!person) throw badUserInput('There is no person with this id.')
    return prisma.person.update({ where: { id }, data: { archivedAt: null } })
  },
  createPersonPhotoUpload: async (_parent, { personId, contentType }, { prisma, fileStorage }) => {
    const extension = PHOTO_TYPES[contentType]
    if (!extension) {
      throw badUserInput('contentType must be image/webp, image/jpeg or image/png.')
    }
    if (!fileStorage) throw badUserInput('Photo uploads need the files in S3 (FILES_STORAGE=s3).')
    const person = await prisma.person.findUnique({ where: { id: personId }, select: { id: true } })
    if (!person) throw badUserInput('There is no person with this id.')

    const photoPath = `${FILES}avatars/${person.id}/${randomUUID()}.${extension}`
    const upload = await fileStorage.createUpload({
      path: photoPath.slice(FILES.length),
      contentType,
      maxBytes: PHOTO_MAX_BYTES,
      expiresInSeconds: PHOTO_UPLOAD_SECONDS,
    })
    return {
      url: upload.url,
      fields: Object.entries(upload.fields).map(([name, value]) => ({ name, value })),
      photoPath,
      expiresAt: upload.expiresAt,
    }
  },
  deletePerson: async (_parent, { id }, { prisma, fileStorage }) => {
    await assertNoDocuments(prisma, 'PERSON', id)
    const person = await prisma.person.delete({ where: { id } })
    removeOldPhoto(person.photoUrl, fileStorage)
    return person
  },
}

// Relation fields use findUnique(...).relation() so Prisma batches the lookups for lists (no N+1).
export const Person: PersonResolvers = {
  ...personCommitteeFields,
  ...accessFields,
  photoUrl: (person, _args, { apiUrl }) => fileUrl(person.photoUrl, apiUrl),
  isOwner: async (person, _args, { prisma }) =>
    (await ownedUnitNumbers(person.id, prisma)).length > 0,
  isTenant: async (person, _args, { prisma }) =>
    (
      (await prisma.person
        .findUnique({ where: { id: person.id } })
        .residences({ where: { type: 'TENANT' }, select: { id: true }, take: 1 })) ?? []
    ).length > 0,
  ownedUnitNumbers: (person, _args, { prisma }) => ownedUnitNumbers(person.id, prisma),
  residenceUnitNumbers: (person, _args, { prisma }) => residenceUnitNumbers(person.id, prisma),
  user: (person, _args, { prisma, access }) =>
    access.canReadPerson(person.id)
      ? prisma.user.findUnique({ where: { personId: person.id } })
      : null,
  ownerships: async (person, _args, { prisma }) =>
    (await prisma.person
      .findUnique({ where: { id: person.id } })
      .ownerships({ orderBy: { ownerSince: 'asc' } })) ?? [],
  residences: async (person, _args, { prisma }) =>
    (await prisma.person
      .findUnique({ where: { id: person.id } })
      .residences({ orderBy: { residentSince: 'asc' } })) ?? [],
  documents: async (person, { filterByStatus }, { documentsByResource, access }) =>
    access.canReadPerson(person.id)
      ? withStatus(await documentsByResource('PERSON', person.id), filterByStatus)
      : [],
}
