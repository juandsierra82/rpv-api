import { beforeAll, describe, expect, it } from 'vitest'
import { completionMutations } from '../graphql/resolvers/completions.ts'
import { projectMutations } from '../graphql/resolvers/projects.ts'
import { adminContext, day, expectRefused, testDatabase } from '../test/db/database.ts'
import { expectGraphQLError, run } from '../test/helpers.ts'

const db = testDatabase()
const { sql, insert, add, pool } = db

let building: string
let admin: string
let context: ReturnType<typeof adminContext>
beforeAll(async () => {
  building = await add.building()
  admin = await add.user()
  context = adminContext(db, admin)
})

const addWorkflow = (project_id: string, name: string, values: object = {}) =>
  insert('workflows', { project_id, name, ...values })
const addStep = (workflow_id: string, name: string, values: object = {}) =>
  insert('workflow_steps', { workflow_id, name, ...values })
const link = (workflow_id: string, step_id: string, parent_id: string) =>
  insert('step_parents', { workflow_id, step_id, parent_id })

async function project() {
  return add.project(building)
}
async function workflow() {
  const projectId = await project()
  return { projectId, id: await addWorkflow(projectId, 'Work') }
}

/** Until another change is waiting for one that isn't saved yet. */
const waitForLock = () =>
  expect
    .poll(() =>
      sql(`SELECT 1 FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND datname = current_database()`),
    )
    .toHaveLength(1)

/** Start → A and B, side by side. */
async function branches() {
  const { id: workflowId, projectId } = await workflow()
  const start = (await run(
    projectMutations.createWorkflowStep,
    {},
    { input: { workflowId, name: 'Start' } },
    context,
  )) as { id: string }
  const after = async (name: string) =>
    (
      (await run(
        projectMutations.createWorkflowStep,
        {},
        { input: { workflowId, name, parents: [{ parentId: start.id }] } },
        context,
      )) as { id: string }
    ).id
  return { projectId, workflowId, start: start.id, a: await after('A'), b: await after('B') }
}

describe('dates and slugs', () => {
  const dates = (kind: string) => ({
    [`${kind}_start_date`]: '2027-02-01',
    [`${kind}_end_date`]: '2027-01-01',
  })

  it.each(['projected', 'actual'])('%s dates end after they start', async (kind) => {
    const { projectId, id } = await workflow()
    await expectRefused(add.project(building, dates(kind)), `projects_${kind}_dates_check`)
    await expectRefused(
      addWorkflow(projectId, 'Late', { parent_id: id, ...dates(kind) }),
      `workflows_${kind}_dates_check`,
    )
    await expectRefused(addStep(id, 'Late', dates(kind)), `workflow_steps_${kind}_dates_check`)
  })

  it('a slug is lowercase words, and unique', async () => {
    await expectRefused(add.project(building, { slug: 'New Roof' }), 'projects_slug_check')
    await add.project(building, { slug: 'roof' })
    await expectRefused(add.project(building, { slug: 'roof' }), 'projects_slug_key')
  })

  it('a building with projects stays', async () => {
    await project()
    await expectRefused(
      sql('DELETE FROM buildings WHERE id = $1', [building]),
      'projects_building_id_fkey',
    )
  })
})

describe('the line of workflows', () => {
  it('has one first workflow, and one after each', async () => {
    const { projectId, id } = await workflow()
    const rule = 'workflows_project_id_parent_id_key'
    await expectRefused(addWorkflow(projectId, 'Other first'), rule)
    await addWorkflow(projectId, 'Second', { parent_id: id })
    await expectRefused(addWorkflow(projectId, 'Other second', { parent_id: id }), rule)
  })

  it('stays in its project, with names used once', async () => {
    const { projectId, id } = await workflow()
    const other = await project()
    await expectRefused(addWorkflow(other, 'Work', { parent_id: id }), 'parent_id_fkey')
    await expectRefused(
      addWorkflow(projectId, 'Work', { parent_id: id }),
      'workflows_project_id_name_key',
    )
  })

  it('has no circles', async () => {
    const { projectId, id } = await workflow()
    const second = await addWorkflow(projectId, 'Second', { parent_id: id })
    const setParent = (parent: string) =>
      sql('UPDATE workflows SET parent_id = $2 WHERE id = $1', [id, parent])
    await expectRefused(setParent(second), /cannot form a circle/)
    await expectRefused(setParent(id), 'workflows_parent_check')
  })

  it('has no circles even when two changes, each fine alone, form one together', async () => {
    const projectId = await project()
    const ids: Record<string, string> = {}
    let parent_id: string | null = null
    for (const name of ['A', 'B', 'C', 'D', 'E']) {
      parent_id = await addWorkflow(projectId, name, { parent_id })
      ids[name] = parent_id
    }
    const reorder = `UPDATE workflows SET parent_id = new.parent_id
      FROM unnest($1::uuid[], $2::uuid[]) AS new(id, parent_id) WHERE workflows.id = new.id`
    const change = (parents: Record<string, string | null>) => [
      Object.keys(parents).map((name) => ids[name]),
      Object.values(parents).map((name) => (name ? ids[name] : null)),
    ]
    const first = await pool.connect()
    try {
      await first.query('BEGIN')
      // A D E B C
      await first.query(reorder, change({ D: 'A', B: 'E' }))
      // C D A B E. With the first change, A and D would follow each other.
      const second = sql(reorder, change({ C: null, A: 'D', E: 'B' })).then(
        () => 'saved',
        (error: unknown) => String(error),
      )
      await waitForLock()
      await first.query('COMMIT')
      expect(await second).toMatch(/cannot form a circle/)
    } finally {
      first.release()
    }
  })

  // Postgres' own foreign key check also stops the circle above, so this tests the lock by itself.
  it('locks the project during a change, so changes to one project take turns', async () => {
    const { projectId, id } = await workflow()
    const second = await addWorkflow(projectId, 'Second', { parent_id: id })
    const lockProject = () =>
      sql('SELECT 1 FROM projects WHERE id = $1 FOR NO KEY UPDATE NOWAIT', [projectId])
    const change = await pool.connect()
    try {
      await change.query('BEGIN')
      await change.query('UPDATE workflows SET parent_id = $2 WHERE id = $1', [second, id])
      await expectRefused(lockProject(), /could not obtain lock/)
      await change.query('COMMIT')
      await lockProject()
    } finally {
      change.release()
    }
  })

  it('can be rearranged by the API, because it is checked when saved', async () => {
    const { projectId, id } = await workflow()
    const second = await addWorkflow(projectId, 'Second', { parent_id: id })
    const third = await addWorkflow(projectId, 'Third', { parent_id: second })
    await run(projectMutations.moveWorkflow, {}, { id: third, parentId: null }, context)
    const rows = await sql('SELECT name, parent_id FROM workflows WHERE project_id = $1', [
      projectId,
    ])
    expect(rows).toHaveLength(3)
    expect(rows).toEqual(
      expect.arrayContaining([
        { name: 'Third', parent_id: null },
        { name: 'Work', parent_id: third },
        { name: 'Second', parent_id: id },
      ]),
    )
  })
})

describe('the steps of a workflow', () => {
  it('have one start', async () => {
    const { workflowId, a } = await branches()
    const rule = /only one starting step/
    await expectRefused(addStep(workflowId, 'Other start'), rule)
    await expectRefused(sql('DELETE FROM step_parents WHERE step_id = $1', [a]), rule)
  })

  it('can get a new start through the API', async () => {
    const { workflowId, start } = await branches()
    const created = (await run(
      projectMutations.createWorkflowStep,
      {},
      { input: { workflowId, name: 'Before', parents: [] } },
      context,
    )) as { id: string }
    expect(await sql('SELECT parent_id FROM step_parents WHERE step_id = $1', [start])).toEqual([
      { parent_id: created.id },
    ])
  })

  it('have no circles', async () => {
    const { workflowId, a, b } = await branches()
    await link(workflowId, b, a)
    await expectRefused(link(workflowId, a, b), /cannot form a circle/)
    await expectRefused(link(workflowId, a, a), 'step_parents_parent_check')
  })

  it('have no circles even when two changes each add half of one', async () => {
    const { workflowId, a, b } = await branches()
    const insertLink = `INSERT INTO step_parents (id, workflow_id, step_id, parent_id, updated_at)
      VALUES (gen_random_uuid(), $1, $2, $3, now())`
    const first = await pool.connect()
    try {
      await first.query('BEGIN')
      await first.query(insertLink, [workflowId, a, b])
      const second = sql(insertLink, [workflowId, b, a]).then(
        () => 'saved',
        (error: unknown) => String(error),
      )
      await waitForLock()
      await first.query('COMMIT')
      expect(await second).toMatch(/cannot form a circle/)
    } finally {
      first.release()
    }
  })

  it('stay in their workflow, with names and links used once', async () => {
    const { workflowId, start, a } = await branches()
    const other = await branches()
    await expectRefused(link(workflowId, a, other.a), 'parent_id_fkey')
    await expectRefused(link(workflowId, a, start), 'step_parents_step_id_parent_id_key')
    await expectRefused(addStep(workflowId, 'A'), 'workflow_steps_workflow_id_name_key')
  })

  it('go with their project', async () => {
    const { projectId, workflowId } = await branches()
    await sql('DELETE FROM projects WHERE id = $1', [projectId])
    expect(await sql('SELECT 1 FROM workflow_steps WHERE workflow_id = $1', [workflowId])).toEqual(
      [],
    )
    expect(await sql('SELECT 1 FROM step_parents WHERE workflow_id = $1', [workflowId])).toEqual([])
  })
})

describe('schedules', () => {
  const monthly = { repeat_start_date: '2027-01-07', repeat_every: 1, repeat_unit: 'MONTH' }
  const wrong: [string, object][] = [
    ['half a schedule', { repeat_every: 1 }],
    ['every 0 months', { ...monthly, repeat_every: 0 }],
    ['a fifth week', { ...monthly, repeat_week: 5 }],
    ['week 0', { ...monthly, repeat_week: 0 }],
    ['a week of the month every week', { ...monthly, repeat_unit: 'WEEK', repeat_week: 1 }],
    ['only a week', { repeat_week: 1 }],
  ]

  it.each(wrong)('are refused with %s', async (_case, values) => {
    const { projectId, id } = await workflow()
    await expectRefused(add.project(building, values), 'projects_repeat_check')
    await expectRefused(
      addWorkflow(projectId, 'Repeats', { parent_id: id, ...values }),
      'workflows_repeat_check',
    )
    await expectRefused(addStep(id, 'Repeats', values), 'workflow_steps_repeat_check')
  })

  it.each([[null], [1], [4], [-1]])('can have repeat_week %s', async (repeat_week) => {
    await add.project(building, { ...monthly, repeat_week })
  })
})

describe('completions', () => {
  const done = { due_date: '2027-01-07', completed_date: '2027-01-08' }

  it('belong to exactly one record', async () => {
    const { projectId, id } = await workflow()
    const rule = 'completions_one_record_check'
    await expectRefused(insert('completions', done), rule)
    await expectRefused(
      insert('completions', { ...done, project_id: projectId, workflow_id: id }),
      rule,
    )
  })

  it('are saved once per due date, also when two admins click at once', async () => {
    const { projectId, id } = await workflow()
    const step_id = await addStep(id, 'Step')
    for (const owner of [{ project_id: projectId }, { workflow_id: id }, { step_id }]) {
      await insert('completions', { ...done, ...owner })
      await expectRefused(
        insert('completions', { ...done, ...owner }),
        /completions_.*_due_date_key/,
      )
    }
    const repeating = await add.project(building, {
      repeat_start_date: '2026-01-01',
      repeat_every: 1,
      repeat_unit: 'MONTH',
    })
    const input = { type: 'PROJECT', id: repeating, dueDate: day('2026-01-01') }
    const mark = () => run(completionMutations.addCompletion, {}, { input }, context)
    const results = await Promise.allSettled([mark(), mark()])
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    await expectGraphQLError(mark(), 'CONFLICT', /already marked done/)
  })

  it('go with their record and stay when the account is deleted', async () => {
    const { projectId } = await workflow()
    const marked_by_id = await add.user()
    const id = await insert('completions', { ...done, project_id: projectId, marked_by_id })
    await sql('DELETE FROM users WHERE id = $1', [marked_by_id])
    expect(await sql('SELECT marked_by_id FROM completions WHERE id = $1', [id])).toEqual([
      { marked_by_id: null },
    ])
    await sql('DELETE FROM projects WHERE id = $1', [projectId])
    expect(await sql('SELECT 1 FROM completions WHERE id = $1', [id])).toEqual([])
  })
})

describe('vendor assignments', () => {
  it('have a workflow when they have a step, and dates in order', async () => {
    const { projectId, id } = await workflow()
    const step_id = await addStep(id, 'Step')
    const assignment = { project_id: projectId, vendor_id: await add.vendor(), role: 'Roofer' }
    await expectRefused(
      insert('vendor_assignments', { ...assignment, step_id }),
      'vendor_assignments_step_check',
    )
    await expectRefused(
      insert('vendor_assignments', {
        ...assignment,
        start_date: '2027-02-01',
        end_date: '2027-01-01',
      }),
      'vendor_assignments_dates_check',
    )
    const other = await workflow()
    await expectRefused(
      insert('vendor_assignments', { ...assignment, workflow_id: other.id }),
      'workflow_id_fkey',
    )
    await insert('vendor_assignments', { ...assignment, workflow_id: id, step_id })
  })
})
