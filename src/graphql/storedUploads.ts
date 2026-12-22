import type { FileStorage, PresignedUpload } from '../fileStore.ts'
import { badUserInput } from './errors.ts'

/** Files the API stores are served, and saved in the database, under this path. */
export const FILES = '/files/'

export const isStoredFile = (url: string) => url.startsWith(FILES)

/** The file's path in storage: "/files/documents/…" → "documents/…". */
export const storagePath = (url: string) => url.slice(FILES.length)

/** Storage for uploads, or BAD_USER_INPUT without S3. `what` starts the message, e.g. "Photo". */
export function requireStorage(fileStorage: FileStorage | null, what: string): FileStorage {
  if (!fileStorage) {
    throw badUserInput(`${what} uploads need the files in S3 (FILES_STORAGE=s3).`)
  }
  return fileStorage
}

export interface StoredUpload {
  url: string
  fields: { name: string; value: string }[]
  /** What to save once the upload is done, e.g. "/files/documents/…" */
  filePath: string
  expiresAt: Date
}

/** Permission to upload one file, in the shape clients get. `path` is the path in storage. */
export async function createStoredUpload(
  fileStorage: FileStorage,
  input: Parameters<FileStorage['createUpload']>[0],
): Promise<StoredUpload> {
  const { url, fields, expiresAt }: PresignedUpload = await fileStorage.createUpload(input)
  return {
    url,
    fields: Object.entries(fields).map(([name, value]) => ({ name, value })),
    filePath: `${FILES}${input.path}`,
    expiresAt,
  }
}

/** BAD_USER_INPUT with `message` unless the file's upload has finished. */
export async function assertUploaded(
  fileStorage: FileStorage,
  url: string,
  message: string,
): Promise<void> {
  if (!(await fileStorage.exists(storagePath(url)))) throw badUserInput(message)
}
