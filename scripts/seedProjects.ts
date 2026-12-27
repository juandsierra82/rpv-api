import type { ScheduleDay, ScheduleFrequency } from '../src/graphql/generated/resolvers-types.ts'
import { toRepeat } from '../src/projects/schedule.ts'
import type { Prisma } from '../src/generated/prisma/client.ts'
import type {
  PaymentMethod,
  ProjectStatus,
  TransactionKind,
  VendorCredentialType,
} from '../src/generated/prisma/client.ts'

/** Dates are YYYY-MM-DD. */
interface SeedSchedule {
  projectedStartDate?: string
  projectedEndDate?: string
  actualStartDate?: string
  actualEndDate?: string
  /** As in the API's ScheduleInput; `done` are the due dates finished so far. */
  repeat?: {
    startDate: string
    frequency: ScheduleFrequency
    on?: ScheduleDay
    done?: { due: string; completed?: string }[]
  }
}

interface SeedAssignment {
  /** A vendor `key`. */
  vendor: string
  role: string
  startDate?: string
  endDate?: string
}

interface SeedStep extends SeedSchedule {
  name: string
  description?: string
  sortOrder?: number
  /** Names of earlier steps in the same workflow; only the first step has none. */
  after?: { step: string; required?: boolean }[]
  vendors?: SeedAssignment[]
}

interface SeedWorkflow extends SeedSchedule {
  name: string
  description?: string
  parentRequired?: boolean
  vendors?: SeedAssignment[]
  steps?: SeedStep[]
}

interface SeedProject extends SeedSchedule {
  slug: string
  name: string
  summary: string
  status?: ProjectStatus
  /** Tag names. */
  tags?: string[]
  /** Funding directive keys. */
  funding?: string[]
  /** Oldest first; written by the first admin. */
  notes?: string[]
  vendors?: SeedAssignment[]
  /** From first to last. */
  workflows?: SeedWorkflow[]
}

interface SeedVendor {
  key: string
  name: string
  contactName?: string
  email?: string
  phone?: string
  website?: string
  street?: string
  city?: string
  state?: string
  zip?: string
  notes?: string
  tags?: string[]
  credentials?: {
    type: VendorCredentialType
    name: string
    issuer?: string
    number?: string
    issuedDate?: string
    expiresDate?: string
    coverageCents?: number
  }[]
}

interface SeedTransaction {
  /** Only for charges that a later payment applies to. */
  key?: string
  /** A project slug. */
  project: string
  kind: TransactionKind
  amountCents: number
  /** Required for a charge. */
  description?: string
  vendor?: string
  funding?: string
  method?: PaymentMethod
  dueDate?: string
  /** The `key` of an earlier charge. */
  appliesTo?: string
  tags?: string[]
}

export interface SeedProjectData {
  tags?: { name: string; description?: string }[]
  vendors?: SeedVendor[]
  fundingDirectives?: { key: string; name: string; amountCents: number; description?: string }[]
  projects?: SeedProject[]
  transactionGroups?: {
    date: string
    description: string
    reference?: string
    transactions: SeedTransaction[]
  }[]
}

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const date = (value: string | undefined) => (value ? day(value) : null)

/** Names and keys of the file, and the ids their rows got. */
function idMap(kind: string) {
  const ids = new Map<string, string>()
  return {
    add(key: string, id: string) {
      if (ids.has(key)) throw new Error(`Duplicate ${kind} "${key}".`)
      ids.set(key, id)
    },
    get(key: string): string {
      const id = ids.get(key)
      if (!id) throw new Error(`Unknown ${kind} "${key}".`)
      return id
    },
  }
}

/** Tables this file format fills, and their row counts. */
export const countProjectData = async (tx: Prisma.TransactionClient) => ({
  projects: await tx.project.count(),
  vendors: await tx.vendor.count(),
  tags: await tx.tag.count(),
  funding_directives: await tx.fundingDirective.count(),
  transaction_groups: await tx.transactionGroup.count(),
})

export const hasProjectData = (data: SeedProjectData) =>
  [data.tags, data.vendors, data.fundingDirectives, data.projects, data.transactionGroups].some(
    (list) => list && list.length > 0,
  )

/** Projects with their vendors, funding, tags, notes and transactions, for an existing building. */
export async function seedProjects(
  tx: Prisma.TransactionClient,
  data: SeedProjectData,
  buildingId: string,
) {
  const admin = await tx.user.findFirst({ where: { isAdmin: true }, orderBy: { createdAt: 'asc' } })
  const tagIds = idMap('tag')
  const vendorIds = idMap('vendor')
  const fundingIds = idMap('funding directive')
  const projectIds = idMap('project')
  const chargeIds = idMap('transaction')

  const taggings = (names: string[] = []) => ({
    create: names.map((name) => ({ tagId: tagIds.get(name) })),
  })
  const schedule = ({ repeat, ...dates }: SeedSchedule) => ({
    projectedStartDate: date(dates.projectedStartDate),
    projectedEndDate: date(dates.projectedEndDate),
    actualStartDate: date(dates.actualStartDate),
    actualEndDate: date(dates.actualEndDate),
    ...toRepeat(repeat ? { ...repeat, startDate: day(repeat.startDate) } : null),
    completions: {
      create: (repeat?.done ?? []).map(({ due, completed = due }) => ({
        dueDate: day(due),
        completedDate: day(completed),
        markedById: admin?.id,
      })),
    },
  })
  const assign = (
    vendors: SeedAssignment[] = [],
    place: { projectId: string; workflowId?: string; stepId?: string },
  ) =>
    tx.vendorAssignment.createMany({
      data: vendors.map(({ vendor, role, startDate, endDate }) => ({
        ...place,
        vendorId: vendorIds.get(vendor),
        role,
        startDate: date(startDate),
        endDate: date(endDate),
      })),
    })

  for (const tag of data.tags ?? []) {
    tagIds.add(tag.name, (await tx.tag.create({ data: tag })).id)
  }

  for (const { key, tags, credentials = [], ...vendor } of data.vendors ?? []) {
    const created = await tx.vendor.create({
      data: {
        ...vendor,
        taggings: taggings(tags),
        credentials: {
          create: credentials.map((credential) => ({
            ...credential,
            issuedDate: date(credential.issuedDate),
            expiresDate: date(credential.expiresDate),
          })),
        },
      },
    })
    vendorIds.add(key, created.id)
  }

  for (const { key, ...directive } of data.fundingDirectives ?? []) {
    fundingIds.add(key, (await tx.fundingDirective.create({ data: directive })).id)
  }

  for (const project of data.projects ?? []) {
    const { id: projectId } = await tx.project.create({
      data: {
        buildingId,
        slug: project.slug,
        name: project.name,
        summary: project.summary,
        status: project.status,
        ...schedule(project),
        taggings: taggings(project.tags),
        funding: {
          create: (project.funding ?? []).map((key) => ({
            fundingDirectiveId: fundingIds.get(key),
          })),
        },
      },
    })
    projectIds.add(project.slug, projectId)
    await assign(project.vendors, { projectId })

    if (project.notes?.length && !admin) throw new Error('Notes need an admin user to write them.')
    for (const body of project.notes ?? []) {
      await tx.note.create({
        data: { notableType: 'PROJECT', notableId: projectId, userId: admin?.id ?? '', body },
      })
    }

    let parentId: string | null = null
    for (const workflow of project.workflows ?? []) {
      const created: { id: string } = await tx.workflow.create({
        data: {
          projectId,
          parentId,
          parentRequired: workflow.parentRequired,
          name: workflow.name,
          description: workflow.description,
          ...schedule(workflow),
        },
      })
      const workflowId = created.id
      parentId = workflowId
      await assign(workflow.vendors, { projectId, workflowId })

      const stepIds = idMap('step')
      for (const step of workflow.steps ?? []) {
        const { id: stepId } = await tx.workflowStep.create({
          data: {
            workflowId,
            name: step.name,
            description: step.description,
            sortOrder: step.sortOrder,
            ...schedule(step),
          },
        })
        await tx.stepParent.createMany({
          data: (step.after ?? []).map((link) => ({
            workflowId,
            stepId,
            parentId: stepIds.get(link.step),
            isRequired: link.required ?? true,
          })),
        })
        stepIds.add(step.name, stepId)
        await assign(step.vendors, { projectId, workflowId, stepId })
      }
    }
  }

  for (const { transactions, ...group } of data.transactionGroups ?? []) {
    const { id: groupId } = await tx.transactionGroup.create({
      data: { ...group, date: day(group.date), createdById: admin?.id },
    })
    for (const [sortOrder, transaction] of transactions.entries()) {
      const { id } = await tx.transaction.create({
        data: {
          groupId,
          sortOrder,
          transacteeType: 'PROJECT',
          transacteeId: projectIds.get(transaction.project),
          kind: transaction.kind,
          amountCents: transaction.amountCents,
          description: transaction.description,
          vendorId: transaction.vendor && vendorIds.get(transaction.vendor),
          fundingDirectiveId: transaction.funding && fundingIds.get(transaction.funding),
          method: transaction.method,
          dueDate: date(transaction.dueDate),
          coveredCharges: transaction.appliesTo
            ? {
                create: {
                  chargeId: chargeIds.get(transaction.appliesTo),
                  amountCents: transaction.amountCents,
                },
              }
            : undefined,
          taggings: taggings(transaction.tags),
        },
      })
      if (transaction.key) chargeIds.add(transaction.key, id)
    }
  }
}
