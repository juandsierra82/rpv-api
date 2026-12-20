import type { GraphQLResolveInfo } from 'graphql'
import { expect, vi, type Mock } from 'vitest'
import type { PrismaClient } from '../generated/prisma/client.ts'
import type { GraphQLContext } from '../graphql/context.ts'

const methods = [
  'findMany',
  'findFirst',
  'findUnique',
  'findUniqueOrThrow',
  'create',
  'update',
  'delete',
  'count',
] as const

type MockModel = Record<(typeof methods)[number], Mock>

function mockModel(): MockModel {
  return Object.fromEntries(methods.map((method) => [method, vi.fn()])) as MockModel
}

/** A fake Prisma client: every model method is a vi.fn(); $transaction runs its callback with the same fake. */
export function mockPrisma() {
  const prisma = {
    user: mockModel(),
    person: mockModel(),
    unit: mockModel(),
    unitOwner: mockModel(),
    unitResident: mockModel(),
    unitTransaction: mockModel(),
    announcement: mockModel(),
    document: mockModel(),
    documentSection: mockModel(),
    role: mockModel(),
    personRole: mockModel(),
    $transaction: vi.fn(),
  }
  prisma.$transaction.mockImplementation((callback: (tx: typeof prisma) => unknown) =>
    callback(prisma),
  )
  return prisma
}

export type MockPrisma = ReturnType<typeof mockPrisma>

/** Makes `model.findUnique(...)` return a chain whose `relation(...)` resolves to `rows` (Prisma's fluent API). */
export function mockRelation(model: MockModel, relation: string, rows: unknown): Mock {
  const load = vi.fn().mockResolvedValue(rows)
  model.findUnique.mockReturnValue({ [relation]: load })
  return load
}

export function mockContext(
  prisma: MockPrisma,
  overrides: Partial<GraphQLContext> = {},
): GraphQLContext {
  return {
    prisma: prisma as unknown as PrismaClient,
    currentUser: null,
    authService: { authenticate: vi.fn() },
    requestLog: { id: 'test' },
    documentsByResource: vi.fn(),
    ...overrides,
  }
}

/** Calls a resolver from the resolver maps. Async, so a resolver that throws becomes a rejected promise. */
export async function run(
  resolver: unknown,
  parent: unknown,
  args: unknown,
  context: GraphQLContext,
): Promise<unknown> {
  if (typeof resolver !== 'function') throw new Error('Resolver not found')
  const info = {} as GraphQLResolveInfo
  return await (resolver as (...params: unknown[]) => unknown)(parent, args, context, info)
}

export async function expectGraphQLError(
  promise: Promise<unknown>,
  code: string,
  message?: string | RegExp,
): Promise<void> {
  const error = await promise.then(
    () => {
      throw new Error(`Expected a ${code} error, but the resolver succeeded.`)
    },
    (reason: unknown) => reason,
  )
  expect(error).toMatchObject({ extensions: { code } })
  if (message !== undefined) expect(error).toHaveProperty('message', expect.stringMatching(message))
}
