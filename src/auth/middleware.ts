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
