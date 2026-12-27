import type { Request, RequestHandler } from 'express'
import { rateLimit } from 'express-rate-limit'
import {
  getNamedType,
  getNullableType,
  GraphQLError,
  isListType,
  isObjectType,
  Kind,
  type ASTVisitor,
  type FieldNode,
  type GraphQLNamedType,
  type SelectionSetNode,
  type ValidationContext,
} from 'graphql'

/**
 * Limits that keep one visitor (or bot) from overloading the API.
 * Counts are kept in memory: fine for the single API container in production.
 */

/**
 * The visitor's IP: req.ip, read from X-Forwarded-For through the proxies in front of the API
 * (CloudFront, then Caddy; `trust proxy` in app.ts). Until the origin only accepts CloudFront
 * (intents/deployment-plan.md, "Known gaps"), someone calling the server directly could fake it.
 */
export function clientIp(req: Request): string {
  return req.ip ?? 'unknown'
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
    // The custom key is req.ip itself, so express-rate-limit's IPv6 subnet check isn't needed.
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

/** The biggest query allowed, in values it could return as estimated by costLimit. The website's is 40,000. */
export const MAX_QUERY_COST = 100_000

/** Records a list is assumed to have: the real number isn't known before the query runs. */
const LIST_SIZE = 10

/** For a list that has the same list again inside it, e.g. the steps of a step's workflow: a circle, which grows fast. */
const REPEATED_LIST_SIZE = 100

interface Measured {
  size: number
  /** The list fields in it, e.g. "Workflow.steps". */
  lists: Set<string>
}

/**
 * A rule that measures each operation and refuses it above `max`. `fieldSize` gives a field's size
 * from what is selected in it, and `join` adds up fields side by side. Each fragment is measured
 * once however often it's used, so checking a query always stays cheap.
 */
function sizeLimit(
  max: number,
  message: string,
  join: (a: number, b: number) => number,
  fieldSize: (inside: number, isObject: boolean, listSize: number) => number,
) {
  return (context: ValidationContext): ASTVisitor => {
    const schema = context.getSchema()
    const fragments = new Map<string, Measured>()

    const measureFragment = (name: string): Measured => {
      const known = fragments.get(name)
      if (known) return known
      const nothing = { size: 0, lists: new Set<string>() }
      // A fragment inside itself is refused by GraphQL's own rules; this only ends the loop.
      fragments.set(name, nothing)
      const fragment = context.getFragment(name)
      if (!fragment) return nothing
      const measured = measure(
        fragment.selectionSet,
        schema.getType(fragment.typeCondition.name.value),
      )
      fragments.set(name, measured)
      return measured
    }

    const measureField = (field: FieldNode, parent: GraphQLNamedType | undefined): Measured => {
      const name = field.name.value
      // Schema questions (__schema, __type) are deep by nature and only answered outside
      // production (introspection is off there), so they don't count; codegen needs them.
      if (name.startsWith('__')) return { size: 0, lists: new Set() }
      const type = isObjectType(parent) ? parent.getFields()[name]?.type : undefined
      const { size, lists } = field.selectionSet
        ? measure(field.selectionSet, type && getNamedType(type))
        : { size: 0, lists: new Set<string>() }
      const isObject = field.selectionSet !== undefined
      if (!parent || !isObject || !isListType(getNullableType(type))) {
        return { size: fieldSize(size, isObject, 1), lists }
      }
      const list = `${parent.name}.${name}`
      const listSize = lists.has(list) ? REPEATED_LIST_SIZE : LIST_SIZE
      return { size: fieldSize(size, isObject, listSize), lists: new Set([...lists, list]) }
    }

    const measure = (set: SelectionSetNode, parent: GraphQLNamedType | undefined): Measured => {
      const parts = set.selections.map((selection) => {
        if (selection.kind === Kind.FIELD) return measureField(selection, parent)
        if (selection.kind === Kind.FRAGMENT_SPREAD) return measureFragment(selection.name.value)
        const on = selection.typeCondition?.name.value
        return measure(selection.selectionSet, on ? schema.getType(on) : parent)
      })
      return {
        size: parts.reduce((total, { size }) => join(total, size), 0),
        lists: new Set(parts.flatMap(({ lists }) => [...lists])),
      }
    }

    return {
      OperationDefinition(operation) {
        const root = schema.getRootType(operation.operation) ?? undefined
        if (measure(operation.selectionSet, root).size > max) {
          context.reportError(new GraphQLError(message, { nodes: [operation] }))
        }
      },
    }
  }
}

/** GraphQL validation rule: rejects queries nested deeper than `maxDepth` fields. */
export const depthLimit = (maxDepth: number) =>
  sizeLimit(
    // The operation itself is the first level.
    maxDepth - 1,
    `This query is nested too deeply (more than ${String(maxDepth)} levels).`,
    Math.max,
    (inside, isObject) => (isObject ? inside + 1 : 0),
  )

/**
 * GraphQL validation rule: rejects queries that could return too much, e.g. a list inside a list
 * inside a list. Each field counts as one value, times the assumed size of the lists it's in.
 */
export const costLimit = (maxCost: number) =>
  sizeLimit(
    maxCost,
    'This query asks for too much at once. Ask for less, or split it into several queries.',
    (a, b) => a + b,
    (inside, _isObject, listSize) => 1 + inside * listSize,
  )
