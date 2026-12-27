import type { GraphQLResolveInfo } from 'graphql'
import { expect, vi, type Mock } from 'vitest'
import { Prisma, type PrismaClient } from '../generated/prisma/client.ts'
import type { Access } from '../graphql/access.ts'
import type { GraphQLContext } from '../graphql/context.ts'
import { forbidden } from '../graphql/errors.ts'

const methods = [
  'findMany',
  'findFirst',
  'findUnique',
  'findUniqueOrThrow',
  'create',
  'createMany',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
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
    transaction: mockModel(),
    transactionGroup: mockModel(),
    paymentMatch: mockModel(),
    fundingDirective: mockModel(),
    project: mockModel(),
    projectFunding: mockModel(),
    vendor: mockModel(),
    vendorCredential: mockModel(),
    vendorAssignment: mockModel(),
    workflow: mockModel(),
    workflowStep: mockModel(),
    stepParent: mockModel(),
    tag: mockModel(),
    tagging: mockModel(),
    note: mockModel(),
    completion: mockModel(),
    announcement: mockModel(),
    document: mockModel(),
    documentSection: mockModel(),
    signInLink: mockModel(),
    userIdentity: { ...mockModel(), upsert: vi.fn() },
    role: mockModel(),
    building: mockModel(),
    committee: mockModel(),
    committeeMember: mockModel(),
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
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

/** Access that allows every read, like an admin's. Resolver tests use it unless they test the rules. */
export function allowAll(): Access {
  return {
    readsEverything: true,
    isAdmin: true,
    requireAdmin: vi.fn(),
    requireAdminAccount: vi.fn(),
    canReadUnit: vi.fn().mockResolvedValue(true),
    canReadPerson: vi.fn().mockReturnValue(true),
  }
}

/** Access that allows only shared data: no private unit or person data, nothing admin-only. */
export function denyAll(): Access {
  const deny = () => {
    throw forbidden()
  }
  return {
    readsEverything: false,
    isAdmin: false,
    requireAdmin: vi.fn(deny),
    requireAdminAccount: vi.fn(deny),
    canReadUnit: vi.fn().mockResolvedValue(false),
    canReadPerson: vi.fn().mockReturnValue(false),
  }
}

export function mockContext(
  prisma: MockPrisma,
  overrides: Partial<GraphQLContext> = {},
): GraphQLContext {
  return {
    prisma: prisma as unknown as PrismaClient,
    currentUser: null,
    authService: { authenticate: vi.fn() },
    signInLinks: { create: vi.fn(), redeem: vi.fn(), authenticate: vi.fn() },
    access: allowAll(),
    requestLog: { id: 'test' },
    apiUrl: 'http://api.test',
    documentsByResource: vi.fn(),
    assignmentsByProject: vi.fn(),
    transactionsByTransactee: vi.fn(),
    notesByRecord: vi.fn(),
    fileStorage: null,
    cognitoAdmin: null,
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

/** The error Prisma throws for a database code, e.g. P2002 for a value that must be unique. */
export const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('database error', {
    code,
    clientVersion: Prisma.prismaVersion.client,
  })
