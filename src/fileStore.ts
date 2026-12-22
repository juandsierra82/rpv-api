import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3'
import { createPresignedPost } from '@aws-sdk/s3-presigned-post'
import express, { type RequestHandler, type Response } from 'express'
import { log } from './logging/requestLogger.ts'

/**
 * Serves stored document files at /files/<path>, after the auth checks in app.ts.
 * Unknown files fall through to the 404 handler in both stores.
 */

/**
 * Files are served from the site's own address, and admins can upload any file type. A browser
 * would run an uploaded HTML or SVG file as part of the site, so only types that can't run code
 * open in the browser; everything else downloads. `nosniff` stops browsers guessing a riskier type.
 */
const INLINE_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'text/plain',
])
const INLINE_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.txt'])

export function opensInBrowser(contentType: string | undefined): boolean {
  const base = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return INLINE_TYPES.has(base)
}

function setSafetyHeaders(res: Response, inline: boolean) {
  res.set('X-Content-Type-Options', 'nosniff')
  if (!inline) res.set('Content-Disposition', 'attachment')
}

/** Files from a folder on this machine (FILES_STORAGE=local). */
export function localFileStore(dir: string): RequestHandler {
  return express.static(dir, {
    index: false,
    dotfiles: 'deny',
    fallthrough: true,
    setHeaders: (res, filePath) => {
      const extension = extname(filePath).toLowerCase()
      setSafetyHeaders(res, INLINE_EXTENSIONS.has(extension))
    },
  })
}

/** A one-time permission to upload one object straight to S3 (a presigned POST). */
export interface PresignedUpload {
  /** POST multipart/form-data here: every field, then the file last as `file`. */
  url: string
  fields: Record<string, string>
  expiresAt: Date
}

/** Uploads and checks on stored files. Only with FILES_STORAGE=s3; null otherwise. */
export interface FileStorage {
  /** Permission to upload `files/<path>` with exactly this content type and at most maxBytes. */
  createUpload: (input: {
    path: string
    contentType: string
    maxBytes: number
    expiresInSeconds: number
  }) => Promise<PresignedUpload>
  /** True when `files/<path>` exists. */
  exists: (path: string) => Promise<boolean>
  /** Deletes `files/<path>` (the bucket's versioning keeps old versions for a while). */
  remove: (path: string) => Promise<void>
}

/**
 * Files in an S3 bucket (FILES_STORAGE=s3): /files/<path> is the object `files/<path>`.
 * The bucket stays private; the API streams files to signed-in callers (`handler`), and
 * browsers upload straight to it with presigned POSTs (`storage`).
 * Credentials come from the AWS SDK's default chain: AWS_PROFILE locally,
 * AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY on the server.
 */
export function createS3Files({ bucket, region }: { bucket: string; region: string }): {
  handler: RequestHandler
  storage: FileStorage
} {
  const s3 = new S3Client({ region })
  const key = (path: string) => `files/${path.replace(/^\/+/, '')}`

  const storage: FileStorage = {
    async createUpload({ path, contentType, maxBytes, expiresInSeconds }) {
      const { url, fields } = await createPresignedPost(s3, {
        Bucket: bucket,
        Key: key(path),
        Conditions: [
          ['content-length-range', 1, maxBytes],
          ['eq', '$Content-Type', contentType],
        ],
        Fields: { 'Content-Type': contentType },
        Expires: expiresInSeconds,
      })
      return { url, fields, expiresAt: new Date(Date.now() + expiresInSeconds * 1000) }
    },
    async exists(path) {
      try {
        await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key(path) }))
        return true
      } catch (error) {
        const status =
          error instanceof S3ServiceException ? error.$metadata.httpStatusCode : undefined
        if (status === 404 || status === 403) return false
        throw error
      }
    },
    async remove(path) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key(path) }))
    },
  }

  return { handler: s3Handler(s3, bucket), storage }
}

function s3Handler(s3: S3Client, bucket: string): RequestHandler {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next()
      return
    }
    const key = objectKey(req.path)
    if (!key) {
      next()
      return
    }
    const conditions = {
      IfNoneMatch: req.get('if-none-match'),
      IfModifiedSince: parseDate(req.get('if-modified-since')),
    }

    const send = async () => {
      if (req.method === 'HEAD') {
        const head = await s3.send(
          new HeadObjectCommand({ Bucket: bucket, Key: key, ...conditions }),
        )
        setHeaders(res, head)
        res.end()
        return
      }
      const object = await s3.send(
        new GetObjectCommand({ Bucket: bucket, Key: key, ...conditions }),
      )
      setHeaders(res, object)
      if (!(object.Body instanceof Readable)) throw new Error(`S3 returned no body for ${key}`)
      await pipeline(object.Body, res)
    }

    send().catch((error: unknown) => {
      const status =
        error instanceof S3ServiceException ? error.$metadata.httpStatusCode : undefined
      if (status === 304) {
        res.status(304).end()
      } else if (status === 404) {
        next()
      } else if (status === 403) {
        // A missing object can also come back as 403; logged in case the bucket access is wrong.
        log(`S3 denied ${key} (missing file, or the bucket policy doesn't allow it)`)
        next()
      } else if (res.headersSent) {
        res.destroy(error instanceof Error ? error : undefined)
      } else {
        next(error)
      }
    })
  }
}

/** `files/<path>` for a request path like `/bylaws/rules.pdf`; null for paths that can't be files. */
function objectKey(requestPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(requestPath)
  } catch {
    return null
  }
  const segments = decoded.split('/').filter(Boolean)
  // Same rules as express.static with dotfiles: 'deny': no hidden files and no "..".
  if (segments.length === 0 || segments.some((segment) => segment.startsWith('.'))) return null
  return `files/${segments.join('/')}`
}

function parseDate(value: string | undefined): Date | undefined {
  if (!value) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

interface ObjectHeaders {
  ContentType?: string
  ContentLength?: number
  ETag?: string
  LastModified?: Date
}

function setHeaders(res: Response, object: ObjectHeaders) {
  if (object.ContentType) res.type(object.ContentType)
  setSafetyHeaders(res, opensInBrowser(object.ContentType))
  if (object.ContentLength !== undefined) res.set('Content-Length', String(object.ContentLength))
  if (object.ETag) res.set('ETag', object.ETag)
  if (object.LastModified) res.set('Last-Modified', object.LastModified.toUTCString())
  // Files need a signed-in user, so shared caches must not keep them.
  res.set('Cache-Control', 'private, no-cache')
}
