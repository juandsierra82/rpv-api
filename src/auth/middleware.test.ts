import type { Request, Response } from 'express'
import { describe, expect, it, vi } from 'vitest'
import type { AuthUser } from './authService.ts'
import { authenticate, requireUser } from './middleware.ts'

const user: AuthUser = {
  id: 'u1',
  name: 'Ana',
  email: 'ana@example.com',
  isAdmin: false,
  personId: null,
}

const request = {} as unknown as Request

function response(currentUser: AuthUser | null = null) {
  return { locals: { currentUser }, status: vi.fn().mockReturnThis(), json: vi.fn() }
}

describe('authenticate', () => {
  it.each([
    ['a user', user],
    ['nobody', null],
  ])('stores %s for the request', async (_case, found) => {
    const res = response()
    const next = vi.fn()
    const service = { authenticate: vi.fn().mockResolvedValue(found) }
    void authenticate(service)(request, res as unknown as Response, next)
    await vi.waitFor(() => {
      expect(next).toHaveBeenCalledExactlyOnceWith()
    })
    expect(res.locals.currentUser).toBe(found)
  })

  it('passes a failure on without a user', async () => {
    const problem = new Error('provider down')
    const res = response()
    const next = vi.fn()
    const service = { authenticate: vi.fn().mockRejectedValue(problem) }
    void authenticate(service)(request, res as unknown as Response, next)
    await vi.waitFor(() => {
      expect(next).toHaveBeenCalledExactlyOnceWith(problem)
    })
    expect(res.locals.currentUser).toBeNull()
  })
})

describe('requireUser', () => {
  it('lets a signed-in user through', () => {
    const res = response(user)
    const next = vi.fn()
    void requireUser(request, res as unknown as Response, next)
    expect(next).toHaveBeenCalledOnce()
    expect(res.status).not.toHaveBeenCalled()
  })

  it('answers 401 otherwise', () => {
    const res = response()
    const next = vi.fn()
    void requireUser(request, res as unknown as Response, next)
    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })
})
