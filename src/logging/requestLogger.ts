import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { RequestHandler } from 'express'

export interface RequestLog {
  id: string
  /** Filled in by the GraphQL logging plugin, e.g. "query Units { units }". */
  operation?: string
  /** Filled in by the GraphQL logging plugin: "ok" or the error codes. */
  result?: string
}

const requestStorage = new AsyncLocalStorage<RequestLog>()

/** Logs a line tagged with the current request's id, so database queries can be matched to their request. */
export function log(message: string): void {
  const time = new Date().toISOString().slice(11, 23)
  const id = requestStorage.getStore()?.id ?? '--------'
  console.log(`${time} [${id}] ${message}`)
}

export function logError(message: string, error: unknown): void {
  log(message)
  console.error(error)
}

/** Logs every request when it starts and when it finishes: status, time, user and, for GraphQL, the operation. */
export const requestLogger: RequestHandler = (req, res, next) => {
  const requestLog: RequestLog = { id: randomUUID().slice(0, 8) }
  res.locals.requestLog = requestLog
  const started = performance.now()
  const target = `${req.method} ${req.originalUrl.split('?')[0] ?? ''}`

  requestStorage.run(requestLog, () => {
    log(`→ ${target}`)
    res.on('finish', () => {
      const ms = Math.round(performance.now() - started)
      const user = res.locals.currentUser?.id ?? 'anonymous'
      const details = [requestLog.operation, requestLog.result].filter(Boolean).join(' ')
      log(`← ${String(res.statusCode)} ${target} ${String(ms)}ms user=${user} ${details}`.trimEnd())
    })
    next()
  })
}
