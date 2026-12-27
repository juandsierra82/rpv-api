import type { AddressInfo } from 'node:net'
import express from 'express'
import { buildSchema, parse, validate } from 'graphql'
import { describe, expect, it } from 'vitest'
import { costLimit, depthLimit, redeemSignInLinkLimit } from './limits.ts'

const schema = buildSchema(`
  type Node { name: String, child: Node, items: [Item!]! }
  type Item { name: String, node: Node }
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

describe('costLimit', () => {
  const cost = (query: string) => {
    for (let max = 0; max < 5000; max += 1) {
      if (validate(schema, parse(query), [costLimit(max)]).length === 0) return max
    }
    return Infinity
  }

  it('counts every field, and what is in a list ten times', () => {
    expect(cost('{ node { name child { name } } }')).toBe(4)
    expect(cost('{ node { items { name } } }')).toBe(12)
    expect(cost('{ a: node { name } b: node { name } }')).toBe(4)
  })

  it('counts fragments wherever they are used', () => {
    expect(cost('{ node { ...n child { ...n } } } fragment n on Node { items { name } }')).toBe(24)
    expect(cost('{ node { ... on Node { items { name } } } }')).toBe(12)
  })

  it('counts a list that has the same list inside it a hundred times', () => {
    expect(cost('{ node { items { node { items { name } } } } }')).toBe(1202)
  })

  it('stays quick however often fragments repeat each other', () => {
    const fragments = Array.from({ length: 40 }, (_, index) =>
      index < 39
        ? `fragment f${String(index)} on Node { a: child { ...f${String(index + 1)} } b: child { ...f${String(index + 1)} } }`
        : 'fragment f39 on Node { name }',
    )
    const query = `{ node { ...f0 } } ${fragments.join(' ')}`
    const started = performance.now()
    const errors = validate(schema, parse(query), [depthLimit(10), costLimit(1000)])
    expect(errors).toHaveLength(2)
    expect(performance.now() - started).toBeLessThan(500)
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
