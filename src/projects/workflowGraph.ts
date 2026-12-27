import type { Prisma, StepParent, Workflow, WorkflowStep } from '../generated/prisma/client.ts'

/** Loads workflows with all their steps and links, so nothing below them needs another query. */
export const workflowInclude = {
  steps: { include: { parents: true } },
} as const satisfies Prisma.WorkflowInclude

export type StepWithParents = WorkflowStep & { parents: StepParent[] }
export type WorkflowGraph = Workflow & { steps: StepWithParents[] }

/** A step comes after a parent step. */
export interface StepLink {
  stepId: string
  parentId: string
  isRequired: boolean
}

export const linksOf = (workflow: WorkflowGraph): StepLink[] =>
  workflow.steps.flatMap((step) =>
    step.parents.map(({ stepId, parentId, isRequired }) => ({ stepId, parentId, isRequired })),
  )

const byDisplayOrder = (a: WorkflowStep, b: WorkflowStep) =>
  a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)

/** The step's parents or children in display order, each with whether the link is required. */
export function parentsOf(workflow: WorkflowGraph, step: StepWithParents) {
  const steps = new Map(workflow.steps.map((other) => [other.id, other]))
  return step.parents
    .flatMap(({ parentId, isRequired }) => {
      const parent = steps.get(parentId)
      return parent ? [{ step: parent, isRequired }] : []
    })
    .sort((a, b) => byDisplayOrder(a.step, b.step))
}

export function childrenOf(workflow: WorkflowGraph, step: StepWithParents) {
  return workflow.steps
    .flatMap((child) =>
      child.parents
        .filter((link) => link.parentId === step.id)
        .map(({ isRequired }) => ({ step: child, isRequired })),
    )
    .sort((a, b) => byDisplayOrder(a.step, b.step))
}

/** Required parents that are still pending. */
export const waitingOn = (workflow: WorkflowGraph, step: StepWithParents): StepWithParents[] =>
  parentsOf(workflow, step)
    .filter((parent) => parent.isRequired && !parent.step.actualEndDate)
    .map((parent) => parent.step)

/** Pending with nothing to wait for in its own workflow. The workflow itself may have to wait: blockingWorkflow. */
export const isReady = (workflow: WorkflowGraph, step: StepWithParents): boolean =>
  !step.actualEndDate && waitingOn(workflow, step).length === 0

/** Percent of steps done, 0 without steps. */
export function percentComplete(steps: WorkflowStep[]): number {
  if (steps.length === 0) return 0
  return Math.round((steps.filter((step) => step.actualEndDate).length / steps.length) * 100)
}

/** Steps with parents before children; steps side by side by sortOrder, then name. Circles are left out. */
export function orderSteps(workflow: WorkflowGraph): StepWithParents[] {
  const remaining = [...workflow.steps].sort(byDisplayOrder)
  const placed = new Set<string>()
  const ordered: StepWithParents[] = []
  for (;;) {
    const index = remaining.findIndex((step) =>
      step.parents.every((link) => placed.has(link.parentId)),
    )
    const [next] = index === -1 ? [] : remaining.splice(index, 1)
    if (!next) return ordered
    placed.add(next.id)
    ordered.push(next)
  }
}

/** A project's workflows from first to last, following the line of parents. */
export function orderWorkflows<T extends Workflow>(workflows: T[]): T[] {
  const byParent = new Map(workflows.map((workflow) => [workflow.parentId, workflow]))
  const ordered: T[] = []
  for (let next = byParent.get(null); next; next = byParent.get(next.id)) ordered.push(next)
  return ordered
}

const hasPendingSteps = (workflow: WorkflowGraph) =>
  workflow.steps.some((step) => !step.actualEndDate)

/** Completed, or with all its steps done. One without steps is finished only once completed. */
const isFinished = (workflow: WorkflowGraph) =>
  workflow.actualEndDate !== null || (workflow.steps.length > 0 && !hasPendingSteps(workflow))

/**
 * The unfinished workflow this one has to wait for, or null. An archived one is skipped, but what it
 * requires still counts: the workflow after it waits for the one before it.
 */
export function blockingWorkflow(
  workflow: WorkflowGraph,
  workflows: WorkflowGraph[],
  isDone = isFinished,
): WorkflowGraph | null {
  let current = workflow
  while (current.parentRequired) {
    const parent = workflows.find((other) => other.id === current.parentId)
    if (!parent || isDone(parent)) return null
    if (!parent.archivedAt) return parent
    current = parent
  }
  return null
}

/**
 * The active, unfinished workflows that can be worked on now, in the order given. The first is the
 * project's current workflow.
 */
export const openWorkflows = (workflows: WorkflowGraph[]): WorkflowGraph[] =>
  workflows.filter(
    (workflow) =>
      !workflow.archivedAt && !isFinished(workflow) && !blockingWorkflow(workflow, workflows),
  )

export const readySteps = (workflow: WorkflowGraph): StepWithParents[] =>
  orderSteps(workflow).filter((step) => isReady(workflow, step))

/** What's wrong with a workflow's links, or null. `stepIds` are the workflow's steps. */
export function linksProblem(stepIds: string[], links: StepLink[]): string | null {
  const parents = new Map(stepIds.map((id) => [id, new Set<string>()]))
  for (const { stepId, parentId } of links) {
    const stepParents = parents.get(stepId)
    if (!stepParents || !parents.has(parentId)) {
      return 'Steps can only be linked to steps of the same workflow.'
    }
    if (stepId === parentId) return 'A step cannot be its own parent.'
    if (stepParents.has(parentId)) return 'A step lists the same parent twice.'
    stepParents.add(parentId)
  }
  const placed = new Set<string>()
  let size = -1
  while (placed.size > size) {
    size = placed.size
    for (const [id, stepParents] of parents) {
      if ([...stepParents].every((parentId) => placed.has(parentId))) placed.add(id)
    }
  }
  if (placed.size < stepIds.length) return 'Steps cannot form a circle.'
  const starts = [...parents.values()].filter((stepParents) => stepParents.size === 0).length
  return starts > 1 ? 'A workflow can have only one starting step (a step without parents).' : null
}

/** The links after a step is deleted: its children follow its parents, required only if both links were. */
export function linksWithout(stepId: string, links: StepLink[]): StepLink[] {
  const kept = new Map<string, StepLink>()
  const add = (link: StepLink) => {
    const key = `${link.stepId}:${link.parentId}`
    kept.set(key, { ...link, isRequired: link.isRequired || (kept.get(key)?.isRequired ?? false) })
  }
  for (const link of links) {
    if (link.stepId !== stepId && link.parentId !== stepId) add(link)
  }
  const parents = links.filter((link) => link.stepId === stepId)
  for (const child of links.filter((link) => link.parentId === stepId)) {
    for (const parent of parents) {
      add({
        stepId: child.stepId,
        parentId: parent.parentId,
        isRequired: child.isRequired && parent.isRequired,
      })
    }
  }
  return [...kept.values()]
}

const quoted = (items: { name: string }[]) => items.map(({ name }) => `"${name}"`).join(', ')

/** The first completion rule the project's workflows break, or null. */
export function completionProblem(workflows: WorkflowGraph[]): string | null {
  for (const workflow of workflows) {
    for (const step of workflow.steps) {
      const pending = step.actualEndDate ? waitingOn(workflow, step) : []
      if (pending.length > 0) {
        return `"${step.name}" can't be done while required steps before it are pending: ${quoted(pending)}.`
      }
    }
    if (!workflow.actualEndDate) continue
    const pending = orderSteps(workflow).filter((step) => !step.actualEndDate)
    if (pending.length > 0) {
      return `The workflow "${workflow.name}" can't be completed while it has pending steps: ${quoted(pending)}.`
    }
    const blocking = blockingWorkflow(workflow, workflows, (other) => other.actualEndDate !== null)
    if (blocking) {
      return `The workflow "${workflow.name}" can't be completed before the required workflow "${blocking.name}".`
    }
  }
  return null
}
