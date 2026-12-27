import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { beforeAll, describe, expect, it } from 'vitest'
import { testDatabase } from '../test/db/database.ts'
import { migrations } from '../test/db/postgres.ts'

/** Moves unit_transactions into the shared ledger. */
const LEDGER_MIGRATION = '20261227040000_projects_vendors_ledger'

const { sql, insert, add, url } = testDatabase('template1')

describe('moving the old ledger', () => {
  let unit: string
  let charge: string
  let payment: string
  let late: string

  beforeAll(async () => {
    const all = migrations()
    const index = all.findIndex(({ name }) => name === LEDGER_MIGRATION)
    expect(index).toBeGreaterThan(0)
    for (const migration of all.slice(0, index)) await sql(migration.sql)

    unit = await add.unit(await add.building())
    const entry = (values: object) =>
      insert('unit_transactions', {
        unit_id: unit,
        date: '2026-12-01',
        amount_cents: 500,
        ...values,
      })
    charge = await entry({
      kind: 'CHARGE',
      description: 'December fee',
      category: 'MAINTENANCE',
      due_date: '2026-12-15',
      person_id: await add.person(),
      notes: 'Note',
    })
    payment = await entry({
      kind: 'PAYMENT',
      amount_cents: 200,
      date: '2026-11-30',
      reference: '1001',
      method: 'CHECK',
      paid_by: 'Jane',
      applies_to_id: charge,
    })
    // More than is still owed: the rest becomes credit.
    late = await entry({ kind: 'PAYMENT', amount_cents: 400, applies_to_id: charge })
    await entry({ kind: 'CHARGE', description: null })
    await entry({ kind: 'CHARGE', description: ' ' })

    for (const migration of all.slice(index)) await sql(migration.sql)
  })

  it('keeps every field, with one group per entry', async () => {
    const rows = await sql(
      `SELECT t.*, t.due_date::text AS due, g.id AS "group", g.date::text AS posted, g.year,
         g.reference, g.description AS "groupDescription"
       FROM transactions t JOIN transaction_groups g ON g.id = t.group_id`,
    )
    expect(rows).toHaveLength(5)
    expect(rows.find(({ id }) => id === charge)).toMatchObject({
      group: charge,
      transactee_type: 'UNIT',
      transactee_id: unit,
      kind: 'CHARGE',
      category: 'MAINTENANCE',
      amount_cents: 500,
      description: 'December fee',
      groupDescription: 'December fee',
      notes: 'Note',
      due: '2026-12-15',
      posted: '2026-12-01',
      year: 2026,
      person_id: expect.any(String) as string,
    })
    expect(rows.find(({ id }) => id === payment)).toMatchObject({
      kind: 'PAYMENT',
      amount_cents: 200,
      description: null,
      groupDescription: 'Payment',
      reference: '1001',
      method: 'CHECK',
      paid_by: 'Jane',
    })
  })

  it('matches each payment to its charge, up to what was still owed', async () => {
    expect(
      await sql(
        'SELECT payment_id, charge_id, amount_cents FROM payment_matches ORDER BY amount_cents',
      ),
    ).toEqual([
      { payment_id: payment, charge_id: charge, amount_cents: 200 },
      { payment_id: late, charge_id: charge, amount_cents: 300 },
    ])
  })

  it('names charges that had no description, and fills in the totals', async () => {
    expect(
      await sql("SELECT count(*)::int AS count FROM transactions WHERE description = 'Charge'"),
    ).toEqual([{ count: 2 }])
    expect(await sql('SELECT charged_cents, paid_cents FROM units')).toEqual([
      { charged_cents: 1500, paid_cents: 600 },
    ])
  })

  it('numbers the groups by date, and goes on from there', async () => {
    await insert('transaction_groups', { date: '2027-01-01', description: 'New' })
    const rows = await sql('SELECT id, number FROM transaction_groups ORDER BY number')
    expect(rows.map(({ number }) => number as number)).toEqual([1, 2, 3, 4, 5, 6])
    expect(rows[0]?.id).toBe(payment)
  })

  it('leaves the database exactly as prisma/schema.prisma says', async () => {
    const args = ['migrate', 'diff', '--config', 'prisma7.config.ts', '--exit-code']
    const { stdout } = await promisify(execFile)(
      'node_modules/.bin/prisma',
      [...args, '--from-config-datasource', '--to-schema', 'prisma/schema.prisma'],
      { env: { ...process.env, DATABASE_URL: url, SHADOW_DATABASE_URL: undefined } },
    )
    expect(stdout).toContain('No difference detected')
  })
})
