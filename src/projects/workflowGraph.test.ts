import { describe, expect, it } from 'vitest'
import {
  blockingWorkflow,
  childrenOf,
  completionProblem,
  isReady,
  linksProblem,
  linksWithout,
  orderSteps,
  orderWorkflows,
  parentsOf,
  percentComplete,
  waitingOn,
  type StepLink,
  type StepWithParents,
  type WorkflowGraph,
} from './workflowGraph.ts'

const done = new Date('2027-01-10T00:00:00.000Z')

/** "b" after "a" is `link('b', 'a')`; optional with `false`. */
const link = (stepId: string, parentId: string, isRequired = true): StepLink => ({
  stepId,
  parentId,
  isRequired,
})

/** A workflow whose steps are named after their ids; `finished` ones have an actual end date. */
function workflow(
  id: string,
  stepIds: string[],
  links: StepLink[] = [],
  finished: string[] = [],
  fields: Partial<WorkflowGraph> = {},
): WorkflowGraph {
  const steps = stepIds.map((stepId) => ({
    id: stepId,
    name: stepId,
    sortOrder: 0,
    actualEndDate: finished.includes(stepId) ? done : null,
    parents: links.filter((other) => other.stepId === stepId),
  }))
  return {
    id,
    name: id,
    parentId: null,
    parentRequired: true,
    actualEndDate: null,
    archivedAt: null,
    steps,
    ...fields,
  } as unknown as WorkflowGraph
}

const step = (graph: WorkflowGraph, id: string): StepWithParents => {
  const found = graph.steps.find((other) => other.id === id)
  if (!found) throw new Error(`No step ${id}`)
  return found
}
const ids = (items: { id: string }[]) => items.map(({ id }) => id)

// a → b and c → d, where d needs b but not c.
const diamond = [link('b', 'a'), link('c', 'a'), link('d', 'b'), link('d', 'c', false)]

describe('orderSteps', () => {
  it('puts parents before children, whatever order the steps come in', () => {
    expect(ids(orderSteps(workflow('w', ['d', 'c', 'b', 'a'], diamond)))).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
  })

  it('orders steps side by side by sortOrder, then name', () => {
    const graph = workflow('w', ['a', 'b', 'c'], [link('b', 'a'), link('c', 'a')])
    step(graph, 'b').sortOrder = 1
    expect(ids(orderSteps(graph))).toEqual(['a', 'c', 'b'])
  })

  it('leaves out circles instead of looping forever', () => {
    expect(
      ids(orderSteps(workflow('w', ['a', 'b', 'c'], [link('b', 'c'), link('c', 'b')]))),
    ).toEqual(['a'])
  })
})

describe('orderWorkflows', () => {
  it('follows the line of parents', () => {
    const line = [
      workflow('w3', [], [], [], { parentId: 'w2' }),
      workflow('w1', []),
      workflow('w2', [], [], [], { parentId: 'w1' }),
    ]
    expect(ids(orderWorkflows(line))).toEqual(['w1', 'w2', 'w3'])
    expect(orderWorkflows([])).toEqual([])
  })
})

describe('parents, children and readiness', () => {
  it('parentsOf and childrenOf say whether each link is required', () => {
    const graph = workflow('w', ['a', 'b', 'c', 'd'], diamond)
    expect(
      parentsOf(graph, step(graph, 'd')).map((other) => [other.step.id, other.isRequired]),
    ).toEqual([
      ['b', true],
      ['c', false],
    ])
    expect(ids(childrenOf(graph, step(graph, 'a')).map((other) => other.step))).toEqual(['b', 'c'])
  })

  it('a step waits only for required parents', () => {
    const graph = workflow('w', ['a', 'b', 'c', 'd'], diamond, ['a'])
    expect(ids(waitingOn(graph, step(graph, 'd')))).toEqual(['b'])
    expect(isReady(graph, step(graph, 'd'))).toBe(false)
    const later = workflow('w', ['a', 'b', 'c', 'd'], diamond, ['a', 'b'])
    expect(isReady(later, step(later, 'd'))).toBe(true)
  })

  it('a finished step is not ready', () => {
    const graph = workflow('w', ['a'], [], ['a'])
    expect(isReady(graph, step(graph, 'a'))).toBe(false)
  })
})

describe('percentComplete', () => {
  it('rounds, and is 0 without steps', () => {
    expect(percentComplete([])).toBe(0)
    expect(percentComplete(workflow('w', ['a', 'b', 'c'], [], ['a', 'b']).steps)).toBe(67)
  })
})

describe('linksProblem', () => {
  it.each([
    ['no steps', [], []],
    ['one step', ['a'], []],
    ['several parents', ['a', 'b', 'c', 'd'], diamond],
  ])('accepts %s', (_case, steps, links) => {
    expect(linksProblem(steps, links)).toBeNull()
  })

  it.each([
    ['a parent of another workflow', [link('b', 'x')], /same workflow/],
    ['a step of another workflow', [link('x', 'a')], /same workflow/],
    ['a step after itself', [link('b', 'b')], /its own parent/],
    ['the same parent twice', [link('b', 'a'), link('b', 'a', false)], /same parent twice/],
    ['a circle', [link('b', 'c'), link('c', 'b')], /circle/],
    ['no starting step', [link('a', 'c'), link('b', 'a'), link('c', 'b')], /circle/],
    ['two starting steps', [link('c', 'a')], /only one starting step/],
  ])('rejects %s', (_case, links, message) => {
    expect(linksProblem(['a', 'b', 'c'], links)).toMatch(message)
  })
})

describe('linksWithout', () => {
  it("joins the deleted step's children to its parents", () => {
    expect(linksWithout('b', [link('b', 'a'), link('c', 'b')])).toEqual([link('c', 'a')])
  })

  it('makes the new link required only when both old ones were', () => {
    expect(linksWithout('b', [link('b', 'a', false), link('c', 'b')])).toEqual([
      link('c', 'a', false),
    ])
  })

  it('merges with a link that already exists, keeping it required', () => {
    expect(linksWithout('b', [link('b', 'a'), link('c', 'b', false), link('c', 'a')])).toEqual([
      link('c', 'a'),
    ])
    expect(linksWithout('b', [link('b', 'a'), link('c', 'b'), link('c', 'a', false)])).toEqual([
      link('c', 'a'),
    ])
  })

  it("leaves the starting step's children without parents", () => {
    expect(linksWithout('a', [link('b', 'a'), link('c', 'b')])).toEqual([link('c', 'b')])
  })
})

describe('blockingWorkflow', () => {
  const blocking = (middle: Partial<WorkflowGraph>, first: WorkflowGraph) => {
    const last = workflow('last', ['z'], [], [], { parentId: 'middle' })
    const between = workflow('middle', ['m'], [], [], { parentId: 'first', ...middle })
    return blockingWorkflow(last, [last, between, first])?.id ?? null
  }
  const pending = workflow('first', ['a'])
  const finished = workflow('first', ['a'], [], ['a'])
  const archivedAt = done

  it.each([
    ['is pending', {}, pending, 'middle'],
    ['is completed', { actualEndDate: done }, pending, null],
    ['has no steps', { steps: [] }, finished, 'middle'],
    ['has no steps but is completed', { steps: [], actualEndDate: done }, finished, null],
    ['is archived and requires a pending one', { archivedAt }, pending, 'first'],
    ['is archived and requires a finished one', { archivedAt }, finished, null],
    ['is archived and requires none', { archivedAt, parentRequired: false }, pending, null],
  ])('a workflow whose earlier one %s', (_case, middle, first, expected) => {
    expect(blocking(middle, first)).toBe(expected)
  })
})

describe('completionProblem', () => {
  const finished = { actualEndDate: done }

  it('accepts finished work in order, and an optional parent left pending', () => {
    expect(
      completionProblem([
        workflow('w1', ['a', 'b'], [link('b', 'a')], ['a', 'b'], finished),
        workflow('w2', ['c', 'd'], [link('d', 'c', false)], ['d'], { parentId: 'w1' }),
      ]),
    ).toBeNull()
  })

  it('rejects a finished step whose required parent is pending', () => {
    expect(completionProblem([workflow('w', ['a', 'b'], [link('b', 'a')], ['b'])])).toMatch(
      /"b" can't be done .* pending: "a"/,
    )
  })

  it('rejects a completed workflow with pending steps', () => {
    expect(
      completionProblem([workflow('w', ['a', 'b'], [link('b', 'a')], ['a'], finished)]),
    ).toMatch(/"w" can't be completed while it has pending steps: "b"/)
  })

  it('an archived workflow in between passes the requirement on', () => {
    expect(
      completionProblem([
        workflow('w1', ['a']),
        workflow('w2', [], [], [], { parentId: 'w1', archivedAt: done }),
        workflow('w3', [], [], [], { ...finished, parentId: 'w2' }),
      ]),
    ).toMatch(/"w3" can't be completed before the required workflow "w1"/)
  })

  it.each([
    ['required and pending', {}, true, true],
    ['optional', {}, false, false],
    ['archived', { archivedAt: done }, true, false],
    ['completed', finished, true, false],
  ])(
    'a completed workflow whose earlier one is %s',
    (_case, earlier, parentRequired, isProblem) => {
      const problem = completionProblem([
        workflow('w1', [], [], [], earlier),
        workflow('w2', [], [], [], { ...finished, parentId: 'w1', parentRequired }),
      ])
      if (isProblem) expect(problem).toMatch(/before the required workflow "w1"/)
      else expect(problem).toBeNull()
    },
  )
})
