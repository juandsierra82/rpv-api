import type { RequestHandler } from 'express'
import type { AuthService } from './authService.ts'

/** Express middleware: asks the auth service who is calling and stores it in `res.locals.currentUser`. */
export function authenticate(service: AuthService): RequestHandler {
  return (req, res, next) => {
    service.authenticate(req).then(
      (user) => {
        res.locals.currentUser = user
        next()
      },
      (error: unknown) => {
        next(error)
      },
    )
  }
}

/** Rejects the request with 401 unless the auth middleware found a valid user. */
export const requireUser: RequestHandler = (_req, res, next) => {
  if (res.locals.currentUser) {
    next()
    return
  }
  res.status(401).json({ error: 'Authentication required.' })
}
