import { describe, expect, it, vi } from 'vitest'
import {
  assertUploaded,
  createStoredUpload,
  isStoredFile,
  requireStorage,
  storagePath,
} from './storedUploads.ts'

const expiresAt = new Date('2027-03-15T15:45:00.000Z')

const storage = (exists = true) => ({
  createUpload: vi.fn().mockResolvedValue({
    url: 'https://bucket.s3.amazonaws.com/',
    fields: { key: 'k', Policy: 'p' },
    expiresAt,
  }),
  exists: vi.fn().mockResolvedValue(exists),
  remove: vi.fn(),
})

const badInput = (message: string) =>
  expect.objectContaining({ message, extensions: { code: 'BAD_USER_INPUT' } }) as Error

describe('stored file paths', () => {
  it('tells stored files from outside links', () => {
    expect(isStoredFile('/files/documents/a.pdf')).toBe(true)
    expect(isStoredFile('https://example.com/files/a.pdf')).toBe(false)
  })

  it('gives the path in storage', () => {
    expect(storagePath('/files/documents/a.pdf')).toBe('documents/a.pdf')
  })
})

describe('requireStorage', () => {
  it('returns the storage', () => {
    const fileStorage = storage()
    expect(requireStorage(fileStorage, 'Photo')).toBe(fileStorage)
  })

  it('names what needs S3 when there is none', () => {
    expect(() => requireStorage(null, 'Photo')).toThrow(
      badInput('Photo uploads need the files in S3 (FILES_STORAGE=s3).'),
    )
  })
})

describe('createStoredUpload', () => {
  it('asks for the upload and shapes the answer for clients', async () => {
    const fileStorage = storage()
    const input = {
      path: 'documents/1/a.pdf',
      contentType: 'application/pdf',
      maxBytes: 100,
      expiresInSeconds: 60,
    }
    await expect(createStoredUpload(fileStorage, input)).resolves.toEqual({
      url: 'https://bucket.s3.amazonaws.com/',
      fields: [
        { name: 'key', value: 'k' },
        { name: 'Policy', value: 'p' },
      ],
      filePath: '/files/documents/1/a.pdf',
      expiresAt,
    })
    expect(fileStorage.createUpload).toHaveBeenCalledWith(input)
  })
})

describe('assertUploaded', () => {
  it('accepts a file that is in storage', async () => {
    const fileStorage = storage()
    await expect(assertUploaded(fileStorage, '/files/a.pdf', 'Missing.')).resolves.toBeUndefined()
    expect(fileStorage.exists).toHaveBeenCalledWith('a.pdf')
  })

  it("rejects with the caller's message when it isn't", async () => {
    await expect(assertUploaded(storage(false), '/files/a.pdf', 'Missing.')).rejects.toEqual(
      badInput('Missing.'),
    )
  })
})
