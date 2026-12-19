import { Router } from 'express'

/**
 * Auth routes, mounted at /auth.
 * The OAuth login, callback and logout routes will be added here.
 */
export function createAuthRouter(): Router {
  const router = Router()

  // Who is calling? Returns the mock user until OAuth is connected.
  router.get('/me', (_req, res) => {
    res.json({ user: res.locals.currentUser })
  })

  return router
}
