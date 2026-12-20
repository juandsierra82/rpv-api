import { Router } from 'express'

export function createAuthRouter(): Router {
  const router = Router()

  router.get('/me', (_req, res) => {
    const user = res.locals.currentUser
    res.status(user ? 200 : 401).json({ user })
  })

  return router
}
