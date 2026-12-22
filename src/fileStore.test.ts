import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3'
import { createPresignedPost } from '@aws-sdk/s3-presigned-post'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createS3Files, localFileStore, opensInBrowser } from './fileStore.ts'

vi.mock('@aws-sdk/s3-presigned-post', () => ({ createPresignedPost: vi.fn() }))

const s3Error = (status: number) =>
  new S3ServiceException({
    name: 'S3Error',
    $fault: 'client',
    $metadata: { httpStatusCode: status },
    message: `status ${String(status)}`,
  })

/** S3Client.send, replaced for every test: no request reaches AWS. */
const send = vi.fn<(command: unknown) => Promise<unknown>>()
beforeEach(() => {
  send.mockReset()
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(send as never)
})
afterEach(() => {
  vi.mocked(createPresignedPost).mockReset()
})

const files = () => createS3Files({ bucket: 'test-bucket', region: 'us-east-1' })

/** Serves the handler at /files, with a 404 after it, and returns a fetch for it. */
async function serve(
  run: (get: (path: string, init?: RequestInit) => Promise<Response>) => Promise<void>,
) {
  const app = express()
  app.use('/files', files().handler)
  app.use((_req, res) => {
    res.status(404).end()
  })
  const server = app.listen(0)
  const { port } = server.address() as AddressInfo
  try {
    await run((path, init) => fetch(`http://127.0.0.1:${String(port)}/files${path}`, init))
  } finally {
    server.close()
  }
}

const command = (call: number) => send.mock.calls[call]?.[0] as { input: Record<string, unknown> }

describe('S3 file handler', () => {
  it('streams files/<path> with its headers, private to the caller', async () => {
    send.mockResolvedValue({
      Body: Readable.from([Buffer.from('%PDF')]),
      ContentType: 'application/pdf',
      ContentLength: 4,
      ETag: '"abc"',
    })
    await serve(async (get) => {
      const response = await get('/bylaws/rules.pdf')
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('%PDF')
      expect(response.headers.get('content-type')).toBe('application/pdf')
      expect(response.headers.get('etag')).toBe('"abc"')
      expect(response.headers.get('cache-control')).toBe('private, no-cache')
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(response.headers.get('content-disposition')).toBeNull()
    })
    expect(command(0)).toBeInstanceOf(GetObjectCommand)
    expect(command(0).input).toMatchObject({ Bucket: 'test-bucket', Key: 'files/bylaws/rules.pdf' })
  })

  it.each(['text/html', 'image/svg+xml', 'application/javascript', 'application/zip'])(
    'serves %s as a download, so it never runs as part of the site',
    async (contentType) => {
      send.mockResolvedValue({ Body: Readable.from([Buffer.from('x')]), ContentType: contentType })
      await serve(async (get) => {
        const response = await get('/documents/x/file')
        expect(response.headers.get('content-disposition')).toBe('attachment')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      })
    },
  )

  it('opensInBrowser only for types that cannot run code', () => {
    for (const type of [
      'application/pdf',
      'image/png',
      'image/jpeg',
      'TEXT/PLAIN; charset=utf-8',
    ]) {
      expect(opensInBrowser(type)).toBe(true)
    }
    for (const type of ['text/html', 'image/svg+xml', 'application/xml', undefined]) {
      expect(opensInBrowser(type)).toBe(false)
    }
  })

  it('answers 304 when unchanged and falls through to 404 for missing or hidden files', async () => {
    await serve(async (get) => {
      send.mockRejectedValueOnce(s3Error(304))
      expect((await get('/a.pdf', { headers: { 'if-none-match': '"abc"' } })).status).toBe(304)
      expect(command(0).input).toMatchObject({ IfNoneMatch: '"abc"' })

      send.mockRejectedValueOnce(s3Error(404))
      expect((await get('/missing.pdf')).status).toBe(404)

      send.mockClear()
      expect((await get('/.env')).status).toBe(404)
      expect((await get('/%2e%2e/backups/db.dump')).status).toBe(404)
      expect(send).not.toHaveBeenCalled()
    })
  })
})

describe('S3 file storage', () => {
  it('createUpload limits the presigned POST to one key, its type and size', async () => {
    vi.mocked(createPresignedPost).mockResolvedValue({ url: 'https://u', fields: { key: 'k' } })
    const upload = await files().storage.createUpload({
      path: 'avatars/p1/x.webp',
      contentType: 'image/webp',
      maxBytes: 100,
      expiresInSeconds: 300,
    })
    expect(upload).toMatchObject({ url: 'https://u', fields: { key: 'k' } })
    expect(vi.mocked(createPresignedPost).mock.calls[0]?.[1]).toEqual({
      Bucket: 'test-bucket',
      Key: 'files/avatars/p1/x.webp',
      Conditions: [
        ['content-length-range', 1, 100],
        ['eq', '$Content-Type', 'image/webp'],
      ],
      Fields: { 'Content-Type': 'image/webp' },
      Expires: 300,
    })
  })

  it('exists is false for a missing object and remove deletes it', async () => {
    const { storage } = files()
    send.mockResolvedValueOnce({})
    await expect(storage.exists('avatars/p1/x.webp')).resolves.toBe(true)
    expect(command(0)).toBeInstanceOf(HeadObjectCommand)
    send.mockRejectedValueOnce(s3Error(404))
    await expect(storage.exists('avatars/p1/x.webp')).resolves.toBe(false)
    send.mockRejectedValueOnce(s3Error(500))
    await expect(storage.exists('avatars/p1/x.webp')).rejects.toThrow()

    send.mockResolvedValueOnce({})
    await storage.remove('avatars/p1/x.webp')
    expect(command(3)).toBeInstanceOf(DeleteObjectCommand)
    expect(command(3).input).toEqual({ Bucket: 'test-bucket', Key: 'files/avatars/p1/x.webp' })
  })
})

describe('local file store', () => {
  it('opens safe types in the browser and downloads the rest', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'rpv-files-'))
    try {
      await writeFile(path.join(dir, 'rules.pdf'), '%PDF')
      await writeFile(path.join(dir, 'page.html'), '<p>hi</p>')
      const app = express()
      app.use('/files', localFileStore(dir))
      const server = app.listen(0)
      const { port } = server.address() as AddressInfo
      try {
        const get = (file: string) => fetch(`http://127.0.0.1:${String(port)}/files/${file}`)
        const pdf = await get('rules.pdf')
        expect(pdf.headers.get('content-disposition')).toBeNull()
        expect(pdf.headers.get('x-content-type-options')).toBe('nosniff')
        const html = await get('page.html')
        expect(html.headers.get('content-disposition')).toBe('attachment')
      } finally {
        server.close()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
