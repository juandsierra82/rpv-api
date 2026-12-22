import type { Request } from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { mockPrisma } from '../test/helpers.ts'
import { createCognitoAuthService } from './cognitoAuthService.ts'

const { verify, create } = vi.hoisted(() => {
  const verify = vi.fn()
  return { verify, create: vi.fn(() => ({ verify })) }
})
vi.mock('aws-jwt-verify', () => ({ CognitoJwtVerifier: { create } }))

const settings = {
  userPoolId: 'us-east-1_pool',
  clientId: 'client-id',
  domain: 'example.auth.us-east-1.amazoncognito.com',
}
const row = {
  id: 'u1',
  email: 'jane@example.com',
  name: 'Jane',
  isAdmin: true,
  personId: 'p1',
}
const request = (token?: string) =>
  ({ headers: token ? { authorization: `Bearer ${token}` } : {} }) as unknown as Request

const fetchMock = vi.fn()

function userInfo(body: object, ok = true) {
  fetchMock.mockResolvedValue({ ok, json: () => Promise.resolve(body) })
}

function setup() {
  const prisma = mockPrisma()
  const service = createCognitoAuthService(prisma as unknown as PrismaClient, settings)
  return { prisma, service }
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  verify.mockResolvedValue({ sub: 'sub-1' })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('cognito auth service', () => {
  it('checks access tokens for our pool and client', () => {
    setup()
    expect(create).toHaveBeenCalledWith({
      userPoolId: 'us-east-1_pool',
      clientId: 'client-id',
      tokenUse: 'access',
    })
  })

  it('has no login: the frontend signs in with Cognito', () => {
    expect(setup().service.login).toBeUndefined()
  })

  it('rejects a missing or invalid token without asking anything else', async () => {
    const { prisma, service } = setup()
    await expect(service.authenticate(request())).resolves.toBeNull()
    verify.mockRejectedValue(new Error('bad signature'))
    await expect(service.authenticate(request('bad'))).resolves.toBeNull()
    expect(prisma.userIdentity.findUnique).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a known identity is one lookup, without calling Cognito', async () => {
    const { prisma, service } = setup()
    prisma.userIdentity.findUnique.mockResolvedValue({ sub: 'sub-1', userId: 'u1' })
    prisma.user.findUnique.mockResolvedValue(row)
    await expect(service.authenticate(request('token'))).resolves.toEqual(row)
    expect(verify).toHaveBeenCalledWith('token')
    expect(prisma.userIdentity.findUnique).toHaveBeenCalledWith({ where: { sub: 'sub-1' } })
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'u1' },
      include: { person: { select: { archivedAt: true } } },
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a known identity whose user was deleted is rejected', async () => {
    const { prisma, service } = setup()
    prisma.userIdentity.findUnique.mockResolvedValue({ sub: 'sub-1', userId: 'u1' })
    prisma.user.findUnique.mockResolvedValue(null)
    await expect(service.authenticate(request('token'))).resolves.toBeNull()
  })

  it('links a new identity to the user with its verified email', async () => {
    const { prisma, service } = setup()
    prisma.userIdentity.findUnique.mockResolvedValue(null)
    prisma.user.findUnique.mockResolvedValue(row)
    userInfo({ email: 'Jane@Example.com', email_verified: 'true' })

    await expect(service.authenticate(request('token'))).resolves.toEqual(row)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.auth.us-east-1.amazoncognito.com/oauth2/userInfo',
      { headers: { Authorization: 'Bearer token' } },
    )
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: 'jane@example.com' },
      include: { person: { select: { archivedAt: true } } },
    })
    expect(prisma.userIdentity.upsert).toHaveBeenCalledWith({
      where: { sub: 'sub-1' },
      create: { sub: 'sub-1', userId: 'u1' },
      update: {},
    })
  })

  it('accepts email_verified as a boolean too', async () => {
    const { prisma, service } = setup()
    prisma.userIdentity.findUnique.mockResolvedValue(null)
    prisma.user.findUnique.mockResolvedValue(row)
    userInfo({ email: 'jane@example.com', email_verified: true })
    await expect(service.authenticate(request('token'))).resolves.toEqual(row)
  })

  it.each([
    ['an unverified email', { email: 'jane@example.com', email_verified: 'false' }, true],
    ['no email', { email_verified: 'true' }, true],
    ['a failed userInfo call', {}, false],
  ])('rejects %s and stores nothing', async (_case, body, ok) => {
    const { prisma, service } = setup()
    prisma.userIdentity.findUnique.mockResolvedValue(null)
    userInfo(body, ok)
    await expect(service.authenticate(request('token'))).resolves.toBeNull()
    expect(prisma.user.findUnique).not.toHaveBeenCalled()
    expect(prisma.userIdentity.upsert).not.toHaveBeenCalled()
  })

  it('rejects an email that is not in users (not invited)', async () => {
    const { prisma, service } = setup()
    prisma.userIdentity.findUnique.mockResolvedValue(null)
    prisma.user.findUnique.mockResolvedValue(null)
    userInfo({ email: 'stranger@gmail.com', email_verified: 'true' })
    await expect(service.authenticate(request('token'))).resolves.toBeNull()
    expect(prisma.userIdentity.upsert).not.toHaveBeenCalled()
  })
})
