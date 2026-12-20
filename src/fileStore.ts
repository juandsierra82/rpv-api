import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3'
import express, { type RequestHandler, type Response } from 'express'
import { log } from './logging/requestLogger.ts'

/**
 * Serves stored document files at /files/<path>, after the auth checks in app.ts.
 * Unknown files fall through to the 404 handler in both stores.
 */

/** Files from a folder on this machine (FILES_STORAGE=local). */
export function localFileStore(dir: string): RequestHandler {
  return express.static(dir, { index: false, dotfiles: 'deny', fallthrough: true })
}

/**
 * Files from an S3 bucket (FILES_STORAGE=s3): /files/<path> is the object `files/<path>`.
 * The bucket stays private; the API streams the file to the signed-in caller.
 * Credentials come from the AWS SDK's default chain: AWS_PROFILE locally,
 * AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY on the server.
 */
export function s3FileStore({
  bucket,
  region,
}: {
  bucket: string
  region: string
}): RequestHandler {
  const s3 = new S3Client({ region })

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
  if (object.ContentLength !== undefined) res.set('Content-Length', String(object.ContentLength))
  if (object.ETag) res.set('ETag', object.ETag)
  if (object.LastModified) res.set('Last-Modified', object.LastModified.toUTCString())
  // Files need a signed-in user, so shared caches must not keep them.
  res.set('Cache-Control', 'private, no-cache')
}
