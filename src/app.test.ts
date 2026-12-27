import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { RequestHandler } from 'express'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './app.ts'
import type { AuthUser } from './auth/authService.ts'
import type { PrismaClient } from './generated/prisma/client.ts'
import { mockPrisma } from './test/helpers.ts'

const account = { name: 'Ana', email: 'ana@example.com', isAdmin: false, personId: null }
const users: Record<string, AuthUser> = {
  admin: { ...account, id: 'u1', isAdmin: true },
  owner: { ...account, id: 'u2', personId: 'p1' },
  resident: { ...account, id: 'u3' },
}
const prisma = mockPrisma()
const sendFile: RequestHandler = (_req, res) => {
  res.send('the file')
}

let server: Server
let stop: () => Promise<void>
let base: string

beforeAll(async () => {
  const { httpServer, apollo } = await createApp({
    prisma: prisma as unknown as PrismaClient,
    authService: {
      authenticate: ({ headers }) => {
        const token = headers.authorization?.replace('Bearer ', '') ?? ''
        return token === 'broken'
          ? Promise.reject(new Error('secret detail'))
          : Promise.resolve(users[token] ?? null)
      },
    },
    signInLinks: { create: vi.fn(), redeem: vi.fn(), authenticate: vi.fn() },
    corsOrigins: ['https://site.test'],
    files: sendFile,
    fileStorage: null,
    cognitoAdmin: null,
    apiUrl: 'https://api.test',
    isProduction: true,
  })
  server = httpServer
  stop = () => apollo.stop()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => stop())

beforeEach(() => {
  vi.spyOn(console, 'log').mockReturnValue()
  vi.spyOn(console, 'error').mockReturnValue()
  prisma.$queryRaw.mockResolvedValue([])
  prisma.document.findMany.mockResolvedValue([])
  prisma.unitOwner.findMany.mockResolvedValue([])
  prisma.unitResident.findMany.mockResolvedValue([])
})

interface RequestOptions {
  user?: string
  /** The visitor's address: limits count per address. */
  ip?: string
  headers?: Record<string, string>
}
const headersFor = ({ user, ip = '1.1.1.1', headers }: RequestOptions) => ({
  // As CloudFront and Caddy send it; whatever the visitor claims comes before.
  'x-forwarded-for': `9.9.9.9, ${ip}, 10.0.0.1`,
  ...(user && { authorization: `Bearer ${user}` }),
  ...headers,
})
const get = (path: string, options: RequestOptions = {}) =>
  fetch(base + path, { headers: headersFor(options) })
const graphql = (query: string, options: RequestOptions = {}) =>
  fetch(`${base}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headersFor(options) },
    body: JSON.stringify({ query }),
  })
const codeOf = async (response: Response) =>
  ((await response.json()) as { errors?: { extensions: { code: string } }[] }).errors?.[0]
    ?.extensions.code

describe('/health', () => {
  it('is open, and 503 when the database is down', async () => {
    const up = await get('/health')
    expect([up.status, await up.json()]).toEqual([200, { status: 'ok', database: 'ok' }])
    prisma.$queryRaw.mockRejectedValue(new Error('down'))
    expect((await get('/health')).status).toBe(503)
  })
})

describe('sign-in', () => {
  it('/auth/me says who is calling', async () => {
    expect((await get('/auth/me')).status).toBe(401)
    expect((await get('/auth/me', { user: 'unknown' })).status).toBe(401)
    const me = await get('/auth/me', { user: 'owner' })
    expect([me.status, await me.json()]).toEqual([200, { user: users.owner }])
  })

  it('/graphql needs it, and only admins change things', async () => {
    const anonymous = await graphql('{ tags { id } }')
    expect([anonymous.status, await codeOf(anonymous)]).toEqual([401, 'UNAUTHENTICATED'])
    const change = 'mutation { deleteTag(id: "t1") { id } }'
    const resident = await graphql(change, { user: 'resident' })
    expect([resident.status, await codeOf(resident)]).toEqual([403, 'FORBIDDEN'])
    expect(prisma.tag.delete).not.toHaveBeenCalled()
  })

  it('/graphql answers a signed-in user from the database', async () => {
    prisma.tag.findMany.mockResolvedValue([{ id: 't1', name: 'Roof' }])
    const response = await graphql('{ tags { id name } }', { user: 'resident' })
    expect(await response.json()).toEqual({ data: { tags: [{ id: 't1', name: 'Roof' }] } })
  })
})

describe('/files', () => {
  const unitFile = [{ resourceType: 'UNIT', resourceId: 'unit1' }]

  it('needs sign-in', async () => {
    const response = await get('/files/a.pdf')
    expect(response.status).toBe(401)
    expect(await response.text()).not.toContain('the file')
  })

  it("a unit's file is only for its people and admins", async () => {
    prisma.document.findMany.mockResolvedValue(unitFile)
    expect((await get('/files/a.pdf', { user: 'resident' })).status).toBe(403)
    expect(await (await get('/files/a.pdf', { user: 'admin' })).text()).toBe('the file')
    expect((await get('/files/a.pdf', { user: 'owner' })).status).toBe(403)
    prisma.unitOwner.findMany.mockResolvedValue([{ unitId: 'unit1' }])
    expect((await get('/files/a.pdf', { user: 'owner' })).status).toBe(200)
  })
})

describe('limits', () => {
  it('file downloads stop at 120 per visitor, whatever address they claim', async () => {
    const download = (ip: string, claimed = '9.9.9.9') =>
      get('/files/a.pdf', {
        user: 'admin',
        ip,
        headers: { 'x-forwarded-for': `${claimed}, ${ip}, 10.0.0.1` },
      })
    const first = await Promise.all(Array.from({ length: 120 }, () => download('2.2.2.2')))
    expect(first.every(({ status }) => status === 200)).toBe(true)
    expect((await download('2.2.2.2', '8.8.8.8')).status).toBe(429)
    expect((await download('3.3.3.3')).status).toBe(200)
  })

  it('sign-in links stop at 20 tries per visitor, and other queries go on', async () => {
    const redeem = () =>
      graphql('mutation { redeemSignInLink(token: "x") { token } }', { ip: '4.4.4.4' })
    for (let tries = 0; tries < 20; tries++) expect((await redeem()).status).not.toBe(429)
    const refused = await redeem()
    expect([refused.status, await codeOf(refused)]).toEqual([429, 'RATE_LIMITED'])
    expect((await graphql('{ __typename }', { ip: '4.4.4.4' })).status).toBe(200)
  })

  it('rejects queries that are too deep', async () => {
    const deep = `{ projects ${'{ building { projects '.repeat(6)} { id } ${'} }'.repeat(6)} }`
    const response = await graphql(deep, { user: 'admin' })
    expect(response.status).toBe(400)
    expect(await response.text()).toMatch(/deep/i)
  })
})

describe('in production', () => {
  it('hides the schema', async () => {
    const response = await graphql('{ __schema { types { name } } }', { user: 'admin' })
    expect(response.status).toBe(400)
  })

  it('only lets the website call it from a browser', async () => {
    const allowed = async (origin: string) =>
      (await get('/health', { headers: { origin } })).headers.get('access-control-allow-origin')
    expect(await allowed('https://site.test')).toBe('https://site.test')
    expect(await allowed('https://other.test')).toBeNull()
  })

  it('answers unknown paths and unexpected errors without details', async () => {
    const missing = await get('/nothing')
    expect([missing.status, await missing.json()]).toEqual([404, { error: 'Not found' }])
    expect(missing.headers.has('x-powered-by')).toBe(false)
    const failed = await get('/health', { user: 'broken' })
    expect([failed.status, await failed.json()]).toEqual([500, { error: 'Internal server error' }])
  })
})
