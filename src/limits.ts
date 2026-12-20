import type { Request, RequestHandler } from 'express'
import { rateLimit } from 'express-rate-limit'
import {
  GraphQLError,
  Kind,
  type ASTVisitor,
  type FragmentDefinitionNode,
  type SelectionSetNode,
  type ValidationContext,
} from 'graphql'

/**
 * Limits that keep one visitor (or bot) from overloading the API.
 * Counts are kept in memory: fine for the single API container in production.
 */

/**
 * The visitor's IP. Behind Cloudflare it's the CF-Connecting-IP header Cloudflare sets; the
 * server's firewall only lets Cloudflare reach it, so the header can't be faked from outside.
 * Otherwise it's req.ip, which comes from Caddy's X-Forwarded-For (`trust proxy` in app.ts).
 */
export function clientIp(req: Request): string {
  return req.get('cf-connecting-ip') ?? req.ip ?? 'unknown'
}

const tooMany = (what: string) => `Too many ${what}. Please wait a few minutes and try again.`

/** /graphql answers in GraphQL's error shape, so clients read it like any other API error. */
const graphqlBody = (message: string) => ({
  errors: [{ message, extensions: { code: 'RATE_LIMITED', http: { status: 429 } } }],
})

function limiter(
  minutes: number,
  limit: number,
  what: string,
  body: (message: string) => object = (message) => ({ error: message }),
): RequestHandler {
  return rateLimit({
    windowMs: minutes * 60_000,
    limit,
    keyGenerator: clientIp,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: body(tooMany(what)),
    // clientIp may read a header, which express-rate-limit would otherwise warn about.
    validate: { keyGeneratorIpFallback: false },
  })
}

/** /graphql: a page view runs a handful of queries, so this only stops floods. */
export const graphqlLimit = limiter(5, 600, 'requests', graphqlBody)

/** /files: opening documents. */
export const filesLimit = limiter(5, 120, 'file downloads')

/** Opening sign-in links: few per visitor, so nobody can try tokens in bulk. */
const signInLinkLimit = limiter(15, 20, 'sign-in link attempts', graphqlBody)
export const redeemSignInLinkLimit: RequestHandler = (req, res, next) => {
  const body = req.body as { query?: unknown } | undefined
  if (typeof body?.query === 'string' && body.query.includes('redeemSignInLink')) {
    signInLinkLimit(req, res, next)
  } else {
    next()
  }
}

/** The deepest query allowed. The website's deepest query is well under this. */
export const MAX_QUERY_DEPTH = 10

/** GraphQL validation rule: rejects queries nested deeper than `maxDepth` fields. */
export function depthLimit(maxDepth: number) {
  return (context: ValidationContext): ASTVisitor => {
    const fragments = new Map<string, FragmentDefinitionNode>()
    for (const definition of context.getDocument().definitions) {
      if (definition.kind === Kind.FRAGMENT_DEFINITION) {
        fragments.set(definition.name.value, definition)
      }
    }

    const depthOf = (set: SelectionSetNode, depth: number, seen: Set<string>): number => {
      let deepest = depth
      for (const selection of set.selections) {
        if (deepest > maxDepth) break
        if (selection.kind === Kind.FIELD) {
          if (selection.selectionSet) {
            deepest = Math.max(deepest, depthOf(selection.selectionSet, depth + 1, seen))
          }
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
          deepest = Math.max(deepest, depthOf(selection.selectionSet, depth, seen))
        } else {
          const name = selection.name.value
          const fragment = fragments.get(name)
          if (fragment && !seen.has(name)) {
            deepest = Math.max(
              deepest,
              depthOf(fragment.selectionSet, depth, new Set([...seen, name])),
            )
          }
        }
      }
      return deepest
    }

    return {
      OperationDefinition(operation) {
        if (depthOf(operation.selectionSet, 1, new Set()) > maxDepth) {
          context.reportError(
            new GraphQLError(
              `This query is nested too deeply (more than ${String(maxDepth)} levels).`,
              {
                nodes: [operation],
              },
            ),
          )
        }
      },
    }
  }
}
