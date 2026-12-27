import type { Prisma, PrismaClient } from '../../generated/prisma/client.ts'
import {
  blockingWorkflow,
  childrenOf,
  completionProblem,
  isReady,
  linksOf,
  linksProblem,
  linksWithout,
  openWorkflows,
  orderSteps,
  orderWorkflows,
  parentsOf,
  percentComplete,
  readySteps,
  waitingOn,
  workflowInclude,
  type StepLink,
  type StepWithParents,
  type WorkflowGraph,
} from '../../projects/workflowGraph.ts'
import { balanceCents } from '../../ledger/balance.ts'
import { lockLedger } from '../../ledger/ledgerRules.ts'
import { assignedToStep, assignedToWorkflow, currentOnly } from '../assignmentsByProject.ts'
import { badUserInput, conflict, notFound, notNull } from '../errors.ts'
import type {
  MutationResolvers,
  ProjectResolvers,
  QueryResolvers,
  WorkflowResolvers,
  WorkflowStepResolvers,
} from '../generated/resolvers-types.ts'
import { checkSchedule, requiredText } from '../inputChecks.ts'
import type { WorkflowStepParent } from '../models.ts'
import { matchesFilters } from '../transactionsByTransactee.ts'
import { completionList, scheduleFields } from './completions.ts'
import { assertNoDocuments, withStatus } from './documents.ts'
import { hasTags, tagList, toTags } from './tags.ts'

type Tx = Prisma.TransactionClient

export const projectOrder = [{ projectedStartDate: 'desc' }, { name: 'asc' }] as const

/** Prisma batches this lookup, so a list of projects loads all its workflows, steps and links at once. */
const workflowsOf = async (
  project: { id: string },
  prisma: PrismaClient,
): Promise<WorkflowGraph[]> =>
  orderWorkflows(
    (await prisma.project
      .findUnique({ where: { id: project.id } })
      .workflows({ include: workflowInclude })) ?? [],
  )

export const withWorkflow =
  (workflow: WorkflowGraph) =>
  (step: StepWithParents): WorkflowStepParent => ({ ...step, workflow })

function checkSlug(slug: string) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
    throw badUserInput('slug must be lowercase letters and digits joined by "-".')
  }
}

function checkNameFree(kind: string, name: string, others: { id: string; name: string }[]) {
  if (others.some((other) => other.name === name)) {
    throw conflict(`There is already a ${kind} named "${name}" here.`)
  }
}

const loadWorkflows = (tx: Tx, projectId: string): Promise<WorkflowGraph[]> =>
  tx.workflow.findMany({ where: { projectId }, include: workflowInclude })

/**
 * Runs a change to a project's workflows or steps with the project row locked, so two admins can't
 * break a rule together, then checks the completion rules on the result. A broken rule undoes it all.
 */
function changeProject<T>(
  prisma: PrismaClient,
  findProjectId: (tx: Tx) => Promise<string>,
  change: (tx: Tx, workflows: WorkflowGraph[], projectId: string) => Promise<T>,
): Promise<{ result: T; workflows: WorkflowGraph[] }> {
  return prisma.$transaction(async (tx) => {
    const projectId = await findProjectId(tx)
    await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`
    const result = await change(tx, await loadWorkflows(tx, projectId), projectId)
    const workflows = await loadWorkflows(tx, projectId)
    const problem = completionProblem(workflows)
    if (problem) throw conflict(problem)
    return { result, workflows }
  })
}

/** Finds the project of a workflow or step; the error is for an id that doesn't exist. */
const projectOfWorkflow = (id: string, error: () => Error) => async (tx: Tx) => {
  const workflow = await tx.workflow.findUnique({ where: { id }, select: { projectId: true } })
  if (!workflow) throw error()
  return workflow.projectId
}

const projectOfStep = (id: string) => async (tx: Tx) => {
  const step = await tx.workflowStep.findUnique({
    where: { id },
    select: { workflow: { select: { projectId: true } } },
  })
  if (!step) throw notFound()
  return step.workflow.projectId
}

const unknownWorkflow = () => badUserInput('There is no workflow with this id.')

function findWorkflow(workflows: WorkflowGraph[], id: string): WorkflowGraph {
  const workflow = workflows.find((other) => other.id === id)
  if (!workflow) throw notFound()
  return workflow
}

function findStep(workflows: WorkflowGraph[], id: string): WorkflowStepParent {
  for (const workflow of workflows) {
    const step = workflow.steps.find((other) => other.id === id)
    if (step) return withWorkflow(workflow)(step)
  }
  throw notFound()
}

/** An omitted isRequired means required. */
const toLink = <T extends { isRequired?: boolean }>(link: T) => ({
  ...link,
  isRequired: link.isRequired ?? true,
})

/** Checks and saves a workflow's links in place of its current ones. */
async function replaceLinks(tx: Tx, workflowId: string, stepIds: string[], links: StepLink[]) {
  const problem = linksProblem(stepIds, links)
  if (problem) throw badUserInput(problem)
  await tx.stepParent.deleteMany({ where: { workflowId } })
  await tx.stepParent.createMany({ data: links.map((link) => ({ ...link, workflowId })) })
}

/** Makes the workflow that follows `parentId` (null: the first one) follow `newParentId` instead. */
const relinkChild = (tx: Tx, projectId: string, parentId: string | null, newParentId: string) =>
  tx.workflow.updateMany({
    where: { projectId, parentId, id: { not: newParentId } },
    data: { parentId: newParentId },
  })

/** Before a workflow leaves its place: the next one follows the one before, required only if both were. */
async function closeGap(tx: Tx, workflows: WorkflowGraph[], leaving: WorkflowGraph) {
  const child = workflows.find((other) => other.parentId === leaving.id)
  if (!child) return
  await tx.workflow.update({
    where: { id: child.id },
    data: {
      parentId: leaving.parentId,
      parentRequired: child.parentRequired && (leaving.parentRequired || !leaving.parentId),
    },
  })
}

function checkWorkflowParent(workflows: WorkflowGraph[], parentId: string | null) {
  if (parentId && !workflows.some((workflow) => workflow.id === parentId)) {
    throw badUserInput('The parent must be a workflow of the same project.')
  }
}

export const projectQueries: QueryResolvers = {
  projects: (_parent, { buildingId, tagIds }, { prisma }) =>
    prisma.project.findMany({
      where: { buildingId: buildingId ?? undefined, ...hasTags(tagIds) },
      orderBy: [...projectOrder],
    }),
  project: (_parent, { id, slug }, { prisma }) => {
    if (id && !slug) return prisma.project.findUnique({ where: { id } })
    if (slug && !id) return prisma.project.findUnique({ where: { slug } })
    throw badUserInput('Give either id or slug.')
  },
  workflow: (_parent, { id }, { prisma }) =>
    prisma.workflow.findUnique({ where: { id }, include: workflowInclude }),
}

export const projectMutations: MutationResolvers = {
  createProject: (_parent, { input }, { prisma }) => {
    const { schedule, ...fields } = input
    checkSlug(input.slug)
    return prisma.project.create({
      data: {
        ...fields,
        ...checkSchedule({ ...fields, schedule }),
        name: requiredText(input.name, 'name'),
        status: input.status ?? undefined,
      },
    })
  },
  updateProject: (_parent, { id, input }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      const current = await tx.project.findUnique({ where: { id } })
      if (!current) throw notFound()
      const slug = notNull(input.slug, 'slug')
      if (slug !== undefined) checkSlug(slug)
      const name = notNull(input.name, 'name')
      return tx.project.update({
        where: { id },
        data: {
          slug,
          name: name === undefined ? undefined : requiredText(name, 'name'),
          summary: notNull(input.summary, 'summary'),
          status: notNull(input.status, 'status'),
          ...checkSchedule(input, current),
        },
      })
    }),
  deleteProject: (_parent, { id }, { prisma }) =>
    prisma.$transaction(async (tx) => {
      await lockLedger(tx)
      const transactions = await tx.transaction.count({
        where: { transacteeType: 'PROJECT', transacteeId: id },
      })
      if (transactions > 0) {
        throw conflict('This project has transactions, so it cannot be deleted. Close it instead.')
      }
      await assertNoDocuments(tx, 'PROJECT', id)
      return tx.project.delete({ where: { id } })
    }),

  createWorkflow: async (_parent, { input }, { prisma }) => {
    const name = requiredText(input.name, 'name')
    const dates = checkSchedule(input)
    const { result, workflows } = await changeProject(
      prisma,
      async (tx) => {
        const project = await tx.project.findUnique({ where: { id: input.projectId } })
        if (!project) throw badUserInput('There is no project with this id.')
        return project.id
      },
      async (tx, current, projectId) => {
        checkNameFree('workflow', name, current)
        const parentId =
          input.parentId === undefined
            ? (orderWorkflows(current).at(-1)?.id ?? null)
            : input.parentId
        checkWorkflowParent(current, parentId)
        const created = await tx.workflow.create({
          data: {
            projectId,
            parentId,
            parentRequired: input.parentRequired ?? true,
            name,
            description: input.description,
            ...dates,
          },
        })
        await relinkChild(tx, projectId, parentId, created.id)
        return created.id
      },
    )
    return findWorkflow(workflows, result)
  },
  updateWorkflow: async (_parent, { id, input }, { prisma }) => {
    const { workflows } = await changeProject(
      prisma,
      projectOfWorkflow(id, notFound),
      async (tx, all) => {
        const current = findWorkflow(all, id)
        const newName = notNull(input.name, 'name')
        const name = newName === undefined ? current.name : requiredText(newName, 'name')
        checkNameFree(
          'workflow',
          name,
          all.filter((other) => other.id !== id),
        )
        await tx.workflow.update({
          where: { id },
          data: {
            name,
            description: input.description,
            ...checkSchedule(input, current),
            parentRequired: notNull(input.parentRequired, 'parentRequired'),
          },
        })
      },
    )
    return findWorkflow(workflows, id)
  },
  moveWorkflow: async (_parent, { id, parentId }, { prisma }) => {
    if (parentId === undefined) {
      throw badUserInput('Give the parentId it comes after, or null to make it the first one.')
    }
    const { workflows } = await changeProject(
      prisma,
      projectOfWorkflow(id, notFound),
      async (tx, all, projectId) => {
        const current = findWorkflow(all, id)
        checkWorkflowParent(all, parentId)
        if (parentId === id) throw badUserInput('A workflow cannot follow itself.')
        if (parentId === current.parentId) return
        await closeGap(tx, all, current)
        await tx.workflow.update({ where: { id }, data: { parentId } })
        await relinkChild(tx, projectId, parentId, id)
      },
    )
    return findWorkflow(workflows, id)
  },
  archiveWorkflow: async (_parent, { id, archivedAt }, { prisma }) => {
    if (archivedAt && archivedAt > new Date()) {
      throw badUserInput('archivedAt cannot be in the future.')
    }
    const { workflows } = await changeProject(
      prisma,
      projectOfWorkflow(id, notFound),
      // Archiving again keeps the first date.
      (tx) =>
        tx.workflow.updateMany({
          where: { id, archivedAt: null },
          data: { archivedAt: archivedAt ?? new Date() },
        }),
    )
    return findWorkflow(workflows, id)
  },
  unarchiveWorkflow: async (_parent, { id }, { prisma }) => {
    const { workflows } = await changeProject(prisma, projectOfWorkflow(id, notFound), (tx) =>
      tx.workflow.update({ where: { id }, data: { archivedAt: null } }),
    )
    return findWorkflow(workflows, id)
  },
  deleteWorkflow: async (_parent, { id }, { prisma }) => {
    const { result } = await changeProject(
      prisma,
      projectOfWorkflow(id, notFound),
      async (tx, all) => {
        const current = findWorkflow(all, id)
        await closeGap(tx, all, current)
        await tx.workflow.delete({ where: { id } })
        return current
      },
    )
    return result
  },

  createWorkflowStep: async (_parent, { input }, { prisma }) => {
    const name = requiredText(input.name, 'name')
    const dates = checkSchedule(input)
    const { result, workflows } = await changeProject(
      prisma,
      projectOfWorkflow(input.workflowId, unknownWorkflow),
      async (tx, all) => {
        const workflow = findWorkflow(all, input.workflowId)
        checkNameFree('step', name, workflow.steps)
        if (!input.parents && workflow.steps.length > 0) {
          throw badUserInput(
            'Give the parents of the new step, or an empty list to make it the starting step.',
          )
        }
        const created = await tx.workflowStep.create({
          data: {
            workflowId: workflow.id,
            name,
            description: input.description,
            ...dates,
            sortOrder: input.sortOrder ?? 0,
          },
        })
        const start = workflow.steps.find((step) => step.parents.length === 0)
        const added: StepLink[] = input.parents?.length
          ? input.parents.map((link) => ({ ...toLink(link), stepId: created.id }))
          : start
            ? [{ stepId: start.id, parentId: created.id, isRequired: true }]
            : []
        await replaceLinks(
          tx,
          workflow.id,
          [...workflow.steps.map((step) => step.id), created.id],
          [...linksOf(workflow), ...added],
        )
        return created.id
      },
    )
    return findStep(workflows, result)
  },
  updateWorkflowStep: async (_parent, { id, input }, { prisma }) => {
    const { workflows } = await changeProject(prisma, projectOfStep(id), async (tx, all) => {
      const current = findStep(all, id)
      const { workflow } = current
      const newName = notNull(input.name, 'name')
      const name = newName === undefined ? current.name : requiredText(newName, 'name')
      checkNameFree(
        'step',
        name,
        workflow.steps.filter((other) => other.id !== id),
      )
      await tx.workflowStep.update({
        where: { id },
        data: {
          name,
          description: input.description,
          ...checkSchedule(input, current),
          sortOrder: notNull(input.sortOrder, 'sortOrder'),
        },
      })
      const parents = notNull(input.parents, 'parents')
      if (parents) {
        await replaceLinks(
          tx,
          workflow.id,
          workflow.steps.map((step) => step.id),
          [
            ...linksOf(workflow).filter((link) => link.stepId !== id),
            ...parents.map((link) => ({ ...toLink(link), stepId: id })),
          ],
        )
      }
    })
    return findStep(workflows, id)
  },
  deleteWorkflowStep: async (_parent, { id }, { prisma }) => {
    const { result } = await changeProject(prisma, projectOfStep(id), async (tx, all) => {
      const step = findStep(all, id)
      const { workflow } = step
      const stepIds = workflow.steps.map((other) => other.id).filter((other) => other !== id)
      const links = linksWithout(id, linksOf(workflow))
      if (linksProblem(stepIds, links)) {
        throw conflict(
          `Deleting "${step.name}" would leave several starting steps. Link the steps after it first.`,
        )
      }
      await tx.workflowStep.delete({ where: { id } })
      await replaceLinks(tx, workflow.id, stepIds, links)
      return step
    })
    return result
  },
  setWorkflowStepLinks: async (_parent, { workflowId, links }, { prisma }) => {
    const { workflows } = await changeProject(
      prisma,
      projectOfWorkflow(workflowId, notFound),
      async (tx, all) => {
        const workflow = findWorkflow(all, workflowId)
        await replaceLinks(
          tx,
          workflowId,
          workflow.steps.map((step) => step.id),
          links.map(toLink),
        )
      },
    )
    return findWorkflow(workflows, workflowId)
  },
}

export const Project: ProjectResolvers = {
  ...scheduleFields((prisma, id) =>
    prisma.project.findUnique({ where: { id } }).completions(completionList),
  ),
  balanceCents,
  isOngoing: ({ projectedEndDate }) => projectedEndDate === null,
  transactions: async (project, filters, { transactionsByTransactee }) =>
    (await transactionsByTransactee('PROJECT', project.id)).filter((transaction) =>
      matchesFilters(transaction, filters),
    ),
  notes: (project, _args, { notesByRecord, currentUser }) =>
    currentUser?.isAdmin ? notesByRecord('PROJECT', project.id) : [],
  tags: async (project, _args, { prisma }) =>
    toTags(await prisma.project.findUnique({ where: { id: project.id } }).taggings(tagList)),
  fundingDirectives: async (project, _args, { prisma }) =>
    (
      (await prisma.project.findUnique({ where: { id: project.id } }).funding({
        include: { fundingDirective: true },
        orderBy: { fundingDirective: { name: 'asc' } },
      })) ?? []
    ).map((link) => link.fundingDirective),
  documents: async (project, { type, filterByStatus }, { documentsByResource }) =>
    withStatus(await documentsByResource('PROJECT', project.id), filterByStatus, type),
  vendorAssignments: async (project, { current }, { assignmentsByProject }) =>
    currentOnly(await assignmentsByProject(project.id), current),
  building: (project, _args, { prisma }) =>
    prisma.building.findUniqueOrThrow({ where: { id: project.buildingId } }),
  workflows: async (project, { filterByStatus }, { prisma }) =>
    (await workflowsOf(project, prisma)).filter(
      (workflow) =>
        filterByStatus === 'ALL' ||
        (workflow.archivedAt !== null) === (filterByStatus === 'ARCHIVED'),
    ),
  currentWorkflow: async (project, _args, { prisma }) =>
    openWorkflows(await workflowsOf(project, prisma))[0] ?? null,
  currentSteps: async (project, _args, { prisma }) =>
    openWorkflows(await workflowsOf(project, prisma)).flatMap((workflow) =>
      readySteps(workflow).map(withWorkflow(workflow)),
    ),
  percentComplete: async (project, _args, { prisma }) =>
    percentComplete(
      (await workflowsOf(project, prisma)).flatMap((workflow) =>
        workflow.archivedAt ? [] : workflow.steps,
      ),
    ),
}

export const Workflow: WorkflowResolvers = {
  ...scheduleFields((prisma, id) =>
    prisma.workflow.findUnique({ where: { id } }).completions(completionList),
  ),
  vendorAssignments: async (workflow, { current }, { assignmentsByProject }) =>
    assignedToWorkflow(
      currentOnly(await assignmentsByProject(workflow.projectId), current),
      workflow.id,
    ),
  project: (workflow, _args, { prisma }) =>
    prisma.project.findUniqueOrThrow({ where: { id: workflow.projectId } }),
  parent: (workflow, _args, { prisma }) =>
    workflow.parentId
      ? prisma.workflow.findUnique({ where: { id: workflow.parentId }, include: workflowInclude })
      : null,
  isCompleted: (workflow) => workflow.actualEndDate !== null,
  percentComplete: (workflow) => percentComplete(workflow.steps),
  steps: (workflow) => orderSteps(workflow).map(withWorkflow(workflow)),
  currentSteps: (workflow) => readySteps(workflow).map(withWorkflow(workflow)),
}

export const WorkflowStep: WorkflowStepResolvers = {
  ...scheduleFields((prisma, id) =>
    prisma.workflowStep.findUnique({ where: { id } }).completions(completionList),
  ),
  vendorAssignments: async (step, { current }, { assignmentsByProject }) =>
    assignedToStep(
      currentOnly(await assignmentsByProject(step.workflow.projectId), current),
      step.id,
    ),
  isDone: (step) => step.actualEndDate !== null,
  isReady: async ({ workflow, ...step }, _args, { prisma }) => {
    if (!isReady(workflow, step)) return false
    if (!workflow.parentId || !workflow.parentRequired) return true
    return !blockingWorkflow(workflow, await workflowsOf({ id: workflow.projectId }, prisma))
  },
  waitingOn: (step) => waitingOn(step.workflow, step).map(withWorkflow(step.workflow)),
  parents: ({ workflow, ...step }) =>
    parentsOf(workflow, step).map((link) => ({ ...link, step: withWorkflow(workflow)(link.step) })),
  children: ({ workflow, ...step }) =>
    childrenOf(workflow, step).map((link) => ({
      ...link,
      step: withWorkflow(workflow)(link.step),
    })),
}
