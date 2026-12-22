import type { AddressInfo } from 'node:net'
import express from 'express'
import { buildSchema, parse, validate } from 'graphql'
import { describe, expect, it } from 'vitest'
import { depthLimit, redeemSignInLinkLimit } from './limits.ts'

const schema = buildSchema(`
  type Node { name: String, child: Node }
  type Query { node: Node }
`)
const errorsFor = (query: string, maxDepth = 3) =>
  validate(schema, parse(query), [depthLimit(maxDepth)]).map((error) => error.message)

describe('depthLimit', () => {
  it('allows queries up to the limit and rejects deeper ones, fragments included', () => {
    expect(errorsFor('{ node { child { name } } }')).toEqual([])
    expect(errorsFor('{ node { child { child { name } } } }')).toEqual([
      'This query is nested too deeply (more than 3 levels).',
    ])
    expect(
      errorsFor('{ node { ...deep } } fragment deep on Node { child { child { name } } }'),
    ).toHaveLength(1)
  })

  it("doesn't count schema questions, which codegen needs and production refuses anyway", () => {
    expect(
      errorsFor('{ __schema { types { fields { type { ofType { ofType { name } } } } } } }'),
    ).toEqual([])
  })
})

describe('redeemSignInLinkLimit', () => {
  it('allows 20 sign-in link attempts per visitor in 15 minutes, in GraphQL’s error shape', async () => {
    const app = express()
    app.use(express.json())
    app.post('/graphql', redeemSignInLinkLimit, (_req, res) => {
      res.json({ data: {} })
    })
    const server = app.listen(0)
    const { port } = server.address() as AddressInfo
    const post = (query: string) =>
      fetch(`http://127.0.0.1:${String(port)}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query }),
      })
    try {
      const redeem = 'mutation { redeemSignInLink(token: "t") { token } }'
      for (let attempt = 1; attempt <= 20; attempt += 1) {
        expect((await post(redeem)).status).toBe(200)
      }
      const refused = await post(redeem)
      expect(refused.status).toBe(429)
      expect(await refused.json()).toEqual({
        errors: [
          {
            message: 'Too many sign-in link attempts. Please wait a few minutes and try again.',
            extensions: { code: 'RATE_LIMITED', http: { status: 429 } },
          },
        ],
      })
      // Other operations aren't counted against it.
      expect((await post('{ units { number } }')).status).toBe(200)
    } finally {
      server.close()
    }
  })
})
