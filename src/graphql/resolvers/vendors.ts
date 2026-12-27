import type {
  Prisma,
  PrismaClient,
  VendorAssignment as AssignmentModel,
} from '../../generated/prisma/client.ts'
import { balanceCents } from '../../ledger/balance.ts'
import { workflowInclude } from '../../projects/workflowGraph.ts'
import { assignmentOrder, currentOnly, isCurrent } from '../assignmentsByProject.ts'
import { badUserInput, conflict, notFound, notNull } from '../errors.ts'
import type {
  AssignVendorInput,
  MutationResolvers,
  QueryResolvers,
  VendorAssignmentResolvers,
  VendorCredentialResolvers,
  VendorResolvers,
} from '../generated/resolvers-types.ts'
import { checkDates, requiredText } from '../inputChecks.ts'
import { transactionInclude, transactionOrder } from '../transactionsByTransactee.ts'
import { today } from './committees.ts'
import { assertNoDocuments, withStatus } from './documents.ts'
import { withWorkflow } from './projects.ts'
import { hasTags, tagList, toTags } from './tags.ts'

type Tx = Prisma.TransactionClient

/** "125000" → 125000n; undefined and null pass through. At most 18 digits, which fits a bigint column. */
function parseCents(value: string | null | undefined): bigint | null | undefined {
  if (value == null) return value
  if (!/^\d{1,18}$/.test(value)) {
    throw badUserInput(
      'coverageCents must be a whole number of cents, 0 or more, e.g. "100000000".',
    )
  }
  return BigInt(value)
}

/** The assignment's project, workflow and step ids; the levels above the given one are filled in. */
async function findPlace(tx: Tx, { projectId, workflowId, stepId }: AssignVendorInput) {
  if ([projectId, workflowId, stepId].filter(Boolean).length !== 1) {
    throw badUserInput('Give exactly one of projectId, workflowId or stepId.')
  }
  if (stepId) {
    const step = await tx.workflowStep.findUnique({
      where: { id: stepId },
      select: { workflow: { select: { id: true, projectId: true } } },
    })
    if (!step) throw badUserInput('There is no step with this id.')
    return { projectId: step.workflow.projectId, workflowId: step.workflow.id, stepId }
  }
  if (workflowId) {
    const workflow = await tx.workflow.findUnique({
      where: { id: workflowId },
      select: { projectId: true },
    })
    if (!workflow) throw badUserInput('There is no workflow with this id.')
    return { projectId: workflow.projectId, workflowId, stepId: null }
  }
  const project = await tx.project.findUnique({ where: { id: projectId ?? '' } })
  if (!project) throw badUserInput('There is no project with this id.')
  return { projectId: project.id, workflowId: null, stepId: null }
}

type Assignment = Pick<
  AssignmentModel,
  'vendorId' | 'projectId' | 'workflowId' | 'stepId' | 'startDate' | 'endDate'
>

/**
 * CONFLICT when the vendor is already in the same place on overlapping dates (a missing date is open).
 * Locks the project first, so two admins can't both add it. `id` is the assignment being updated.
 */
async function checkOverlap(tx: Tx, assignment: Assignment, id?: string) {
  const { vendorId, projectId, workflowId, stepId, startDate, endDate } = assignment
  await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`
  const other = await tx.vendorAssignment.findFirst({
    where: {
      id: id ? { not: id } : undefined,
      vendorId,
      projectId,
      workflowId,
      stepId,
      AND: [
        endDate ? { OR: [{ startDate: null }, { startDate: { lte: endDate } }] } : {},
        startDate ? { OR: [{ endDate: null }, { endDate: { gte: startDate } }] } : {},
      ],
    },
  })
  if (other) {
    throw conflict(
      `This vendor is already assigned here as "${other.role}" during those dates. Change or end that assignment first.`,
    )
  }
}

const workflowOf = (workflowId: string, prisma: PrismaClient) =>
  prisma.workflow.findUniqueOrThrow({ where: { id: workflowId }, include: workflowInclude })

export const vendorQueries: QueryResolvers = {
  vendors: (_parent, { filterByStatus, tagIds }, { prisma }) =>
    prisma.vendor.findMany({
      where: {
        ...(filterByStatus === 'ALL'
          ? {}
          : { archivedAt: filterByStatus === 'ARCHIVED' ? { not: null } : null }),
        ...hasTags(tagIds),
      },
      orderBy: { name: 'asc' },
    }),
  vendor: (_parent, { id }, { prisma }) => prisma.vendor.findUnique({ where: { id } }),
}

export const vendorMutations: MutationResolvers = {
  createVendor: (_parent, { input }, { prisma }) =>
    prisma.vendor.create({ data: { ...input, name: requiredText(input.name, 'name') } }),
  updateVendor: (_parent, { id, input }, { prisma }) => {
    const name = notNull(input.name, 'name')
    return prisma.vendor.update({
      where: { id },
      data: { ...input, name: name === undefined ? undefined : requiredText(name, 'name') },
    })
  },
  archiveVendor: async (_parent, { id, archivedAt }, { prisma }) => {
    if (archivedAt && archivedAt > new Date()) {
      throw badUserInput('archivedAt cannot be in the future.')
    }
    const vendor = await prisma.vendor.findUnique({ where: { id } })
    if (!vendor) throw notFound()
    if (vendor.archivedAt) return vendor
    return prisma.vendor.update({ where: { id }, data: { archivedAt: archivedAt ?? new Date() } })
  },
  unarchiveVendor: (_parent, { id }, { prisma }) =>
    prisma.vendor.update({ where: { id }, data: { archivedAt: null } }),
  deleteVendor: async (_parent, { id }, { prisma }) => {
    if ((await prisma.vendorAssignment.count({ where: { vendorId: id } })) > 0) {
      throw conflict('This vendor has been assigned to projects. Archive it instead.')
    }
    if ((await prisma.transaction.count({ where: { vendorId: id } })) > 0) {
      throw conflict('This vendor has transactions. Archive it instead.')
    }
    await assertNoDocuments(prisma, 'VENDOR', id)
    return prisma.vendor.delete({ where: { id } })
  },

  addVendorCredential: async (_parent, { input }, { prisma }) => {
    const name = requiredText(input.name, 'name')
    checkDates(input.issuedDate, input.expiresDate, 'expiresDate', 'issuedDate')
    const coverageCents = parseCents(input.coverageCents)
    const vendor = await prisma.vendor.findUnique({ where: { id: input.vendorId } })
    if (!vendor) throw badUserInput('There is no vendor with this id.')
    return prisma.vendorCredential.create({ data: { ...input, name, coverageCents } })
  },
  updateVendorCredential: (_parent, { id, input }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const current = await tx.vendorCredential.findUnique({ where: { id } })
      if (!current) throw notFound()
      const name = notNull(input.name, 'name')
      const { issuedDate = current.issuedDate, expiresDate = current.expiresDate } = input
      checkDates(issuedDate, expiresDate, 'expiresDate', 'issuedDate')
      return tx.vendorCredential.update({
        where: { id },
        data: {
          type: notNull(input.type, 'type'),
          name: name === undefined ? undefined : requiredText(name, 'name'),
          issuer: input.issuer,
          number: input.number,
          issuedDate,
          expiresDate,
          coverageCents: parseCents(input.coverageCents),
          notes: input.notes,
        },
      })
    }),
  removeVendorCredential: (_parent, { id }, { prisma }) =>
    prisma.vendorCredential.delete({ where: { id } }),

  assignVendor: (_parent, { input }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const role = requiredText(input.role, 'role')
      checkDates(input.startDate, input.endDate, 'endDate')
      const place = await findPlace(tx, input)
      const vendor = await tx.vendor.findUnique({ where: { id: input.vendorId } })
      if (!vendor) throw badUserInput('There is no vendor with this id.')
      if (vendor.archivedAt) throw badUserInput('This vendor is archived. Unarchive it first.')
      const assignment = {
        ...place,
        vendorId: vendor.id,
        startDate: input.startDate ?? null,
        endDate: input.endDate ?? null,
      }
      await checkOverlap(tx, assignment)
      return tx.vendorAssignment.create({ data: { ...assignment, role } })
    }),
  updateVendorAssignment: (_parent, { id, input }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const current = await tx.vendorAssignment.findUnique({ where: { id } })
      if (!current) throw notFound()
      const role = notNull(input.role, 'role')
      const { startDate = current.startDate, endDate = current.endDate } = input
      checkDates(startDate, endDate, 'endDate')
      await checkOverlap(tx, { ...current, startDate, endDate }, id)
      return tx.vendorAssignment.update({
        where: { id },
        data: {
          role: role === undefined ? undefined : requiredText(role, 'role'),
          startDate,
          endDate,
        },
      })
    }),
  removeVendorAssignment: (_parent, { id }, { prisma }) =>
    prisma.vendorAssignment.delete({ where: { id } }),
}

export const Vendor: VendorResolvers = {
  balanceCents,
  tags: async (vendor, _args, { prisma }) =>
    toTags(await prisma.vendor.findUnique({ where: { id: vendor.id } }).taggings(tagList)),
  transactions: async (vendor, { year, kind }, { prisma }) =>
    (await prisma.vendor.findUnique({ where: { id: vendor.id } }).transactions({
      where: { kind: kind ?? undefined, group: { year: year ?? undefined } },
      include: transactionInclude,
      orderBy: [...transactionOrder],
    })) ?? [],
  documents: async (vendor, { filterByStatus }, { documentsByResource }) =>
    withStatus(await documentsByResource('VENDOR', vendor.id), filterByStatus),
  credentials: async (vendor, { type }, { prisma }) =>
    (await prisma.vendor.findUnique({ where: { id: vendor.id } }).credentials({
      where: { type: type ?? undefined },
      orderBy: [{ expiresDate: { sort: 'asc', nulls: 'last' } }, { name: 'asc' }],
    })) ?? [],
  assignments: async (vendor, { current }, { prisma }) =>
    currentOnly(
      (await prisma.vendor
        .findUnique({ where: { id: vendor.id } })
        .assignments({ orderBy: [...assignmentOrder] })) ?? [],
      current,
    ),
}

export const VendorCredential: VendorCredentialResolvers = {
  isExpired: (credential) => credential.expiresDate !== null && credential.expiresDate < today(),
  coverageCents: (credential) => credential.coverageCents?.toString() ?? null,
}

export const VendorAssignment: VendorAssignmentResolvers = {
  isCurrent,
  vendor: (assignment, _args, { prisma }) =>
    assignment.vendor ?? prisma.vendor.findUniqueOrThrow({ where: { id: assignment.vendorId } }),
  project: (assignment, _args, { prisma }) =>
    prisma.project.findUniqueOrThrow({ where: { id: assignment.projectId } }),
  workflow: (assignment, _args, { prisma }) =>
    assignment.workflowId ? workflowOf(assignment.workflowId, prisma) : null,
  step: async (assignment, _args, { prisma }) => {
    if (!assignment.workflowId || !assignment.stepId) return null
    const workflow = await workflowOf(assignment.workflowId, prisma)
    const step = workflow.steps.find((other) => other.id === assignment.stepId)
    return step ? withWorkflow(workflow)(step) : null
  },
}
