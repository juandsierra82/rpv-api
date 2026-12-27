import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { fundingMutations } from '../graphql/resolvers/funding.ts'
import { transactionMutations } from '../graphql/resolvers/transactions.ts'
import { adminContext, day, expectRefused, testDatabase } from '../test/db/database.ts'
import { expectGraphQLError, run } from '../test/helpers.ts'

const db = testDatabase()
const { sql, insert, add } = db

let unit: string
let otherUnit: string
let project: string
let vendor: string
let directive: string
let admin: string
let context: ReturnType<typeof adminContext>

beforeAll(async () => {
  const building = await add.building()
  unit = await add.unit(building)
  otherUnit = await add.unit(building)
  project = await add.project(building)
  vendor = await add.vendor()
  directive = await add.directive()
  admin = await add.user()
  await insert('project_funding', { project_id: project, funding_directive_id: directive })
  context = adminContext(db, admin)
})

interface Group {
  id: string
  number: number
}

const createGroup = (transactions: object[]) =>
  run(
    transactionMutations.createTransactionGroup,
    {},
    { input: { date: day('2027-01-15'), description: 'Group', transactions } },
    context,
  ) as Promise<Group>
const updateGroup = (id: string, transactions: object[]) =>
  run(
    transactionMutations.updateTransactionGroup,
    {},
    { id, input: { transactions } },
    context,
  ) as Promise<Group>
const deleteGroup = (id: string) =>
  run(transactionMutations.deleteTransactionGroup, {}, { id }, context)
const reverse = (id: string) =>
  run(
    transactionMutations.reverseTransactionGroup,
    {},
    { id, date: day('2027-02-01') },
    context,
  ) as Promise<Group>
const markSent = (id: string) =>
  run(transactionMutations.markTransactionGroupsSent, {}, { ids: [id] }, context)

const unitEntry = (kind: string, amountCents: number, fields: object = {}) => ({
  transacteeType: 'UNIT',
  transacteeId: unit,
  kind,
  amountCents,
  description: 'Maintenance',
  ...fields,
})
const projectEntry = (kind: string, amountCents: number, fields: object = {}) => ({
  ...unitEntry(kind, amountCents),
  transacteeType: 'PROJECT',
  transacteeId: project,
  vendorId: vendor,
  fundingDirectiveId: directive,
  ...fields,
})

const idsOf = async (group: { id: string }) =>
  (
    await sql<{ id: string }>(
      'SELECT id FROM transactions WHERE group_id = $1 ORDER BY sort_order',
      [group.id],
    )
  ).map(({ id }) => id)
const firstId = async (group: { id: string }) => (await idsOf(group))[0] ?? ''

async function totals(table: string, id: string) {
  const [row] = await sql<Record<string, unknown>>(`SELECT * FROM ${table} WHERE id = $1`, [id])
  return row ?? {}
}
/** What a change adds to the charged and paid totals of a record. */
async function changeIn(table: string, id: string, change: () => Promise<unknown>) {
  const before = await totals(table, id)
  await change()
  const after = await totals(table, id)
  return [
    Number(after.charged_cents) - Number(before.charged_cents),
    Number(after.paid_cents) - Number(before.paid_cents),
  ]
}

/** A row added past the API. */
const rawTransaction = (groupId: string, values: object = {}) =>
  insert('transactions', {
    group_id: groupId,
    transactee_type: 'UNIT',
    transactee_id: unit,
    kind: 'CHARGE',
    amount_cents: 100,
    description: 'Raw',
    ...values,
  })
const rawGroup = (values: object = {}) =>
  insert('transaction_groups', { date: '2027-01-15', description: 'Raw', ...values })

/** Records whose stored totals differ from the sum of their transactions. */
const wrongTotals = () =>
  sql(`
    WITH sums AS (
      SELECT transactee_type, transactee_id, vendor_id, funding_directive_id,
        CASE kind WHEN 'CHARGE' THEN amount_cents ELSE 0 END AS charged,
        CASE kind WHEN 'PAYMENT' THEN amount_cents ELSE 0 END AS paid
      FROM transactions
    )
    SELECT 'unit' AS record, r.id FROM units r LEFT JOIN sums s
      ON s.transactee_type = 'UNIT' AND s.transactee_id = r.id
      GROUP BY r.id HAVING r.charged_cents <> COALESCE(sum(charged), 0)
        OR r.paid_cents <> COALESCE(sum(paid), 0)
    UNION ALL
    SELECT 'project', r.id FROM projects r LEFT JOIN sums s
      ON s.transactee_type = 'PROJECT' AND s.transactee_id = r.id
      GROUP BY r.id HAVING r.charged_cents <> COALESCE(sum(charged), 0)
        OR r.paid_cents <> COALESCE(sum(paid), 0)
    UNION ALL
    SELECT 'vendor', r.id FROM vendors r LEFT JOIN sums s ON s.vendor_id = r.id
      GROUP BY r.id HAVING r.charged_cents <> COALESCE(sum(charged), 0)
        OR r.paid_cents <> COALESCE(sum(paid), 0)
    UNION ALL
    SELECT 'directive', r.id FROM funding_directives r LEFT JOIN sums s
      ON s.funding_directive_id = r.id
      GROUP BY r.id HAVING
        r.unit_charged_cents <> COALESCE(sum(charged) FILTER (WHERE transactee_type = 'UNIT'), 0)
        OR r.unit_paid_cents <> COALESCE(sum(paid) FILTER (WHERE transactee_type = 'UNIT'), 0)
        OR r.project_charged_cents
          <> COALESCE(sum(charged) FILTER (WHERE transactee_type = 'PROJECT'), 0)
        OR r.project_paid_cents
          <> COALESCE(sum(paid) FILTER (WHERE transactee_type = 'PROJECT'), 0)
  `)

afterEach(async () => {
  expect(await wrongTotals()).toEqual([])
})

describe('stored totals', () => {
  it('a project charge and its payment count on the project, vendor and directive', async () => {
    const both = async () => {
      const charge = await firstId(await createGroup([projectEntry('CHARGE', 9000)]))
      await createGroup([projectEntry('PAYMENT', 4000, { appliesToId: charge })])
    }
    const before = await totals('funding_directives', directive)
    const vendorBefore = await totals('vendors', vendor)
    expect(await changeIn('projects', project, both)).toEqual([9000, 4000])
    expect(await totals('vendors', vendor)).toMatchObject({
      charged_cents: Number(vendorBefore.charged_cents) + 9000,
      paid_cents: Number(vendorBefore.paid_cents) + 4000,
    })
    expect(await totals('funding_directives', directive)).toMatchObject({
      project_charged_cents: Number(before.project_charged_cents) + 9000,
      project_paid_cents: Number(before.project_paid_cents) + 4000,
      unit_charged_cents: before.unit_charged_cents,
    })
  })

  it("a unit's transactions count on the unit and on the directive's unit totals", async () => {
    const fields = { fundingDirectiveId: directive }
    const before = await totals('funding_directives', directive)
    const add = () =>
      createGroup([unitEntry('CHARGE', 700, fields), unitEntry('PAYMENT', 200, fields)])
    expect(await changeIn('units', unit, add)).toEqual([700, 200])
    expect(await totals('funding_directives', directive)).toMatchObject({
      unit_charged_cents: Number(before.unit_charged_cents) + 700,
      unit_paid_cents: Number(before.unit_paid_cents) + 200,
      project_charged_cents: before.project_charged_cents,
    })
  })

  it('follow edits: a new amount, a removed line, and a move to another unit', async () => {
    const group = await createGroup([unitEntry('CHARGE', 500), unitEntry('CHARGE', 300)])
    const first = await firstId(group)
    const edit = (fields: object) => () =>
      updateGroup(group.id, [unitEntry('CHARGE', 800, { id: first, ...fields })])
    expect(await changeIn('units', unit, edit({}))).toEqual([0, 0])
    const toOther = edit({ transacteeId: otherUnit })
    const otherBefore = await totals('units', otherUnit)
    expect(await changeIn('units', unit, toOther)).toEqual([-800, 0])
    expect((await totals('units', otherUnit)).charged_cents).toBe(
      Number(otherBefore.charged_cents) + 800,
    )
  })

  it('go back after deleting or reversing a group', async () => {
    const deleted = await createGroup([projectEntry('CHARGE', 1000)])
    expect(await changeIn('projects', project, () => deleteGroup(deleted.id))).toEqual([-1000, 0])

    const charge = await createGroup([projectEntry('CHARGE', 1000)])
    const appliesToId = await firstId(charge)
    const payment = await createGroup([projectEntry('PAYMENT', 1000, { appliesToId })])
    expect(await changeIn('projects', project, () => reverse(payment.id))).toEqual([0, -1000])
    expect(await changeIn('projects', project, () => reverse(charge.id))).toEqual([-1000, 0])
  })

  it('stay right when many admins save at once, and every group gets its own number', async () => {
    const groups = await Promise.all(
      Array.from({ length: 12 }, (_value, index) =>
        createGroup([
          projectEntry('CHARGE', 100 + index),
          unitEntry('PAYMENT', 10, { transacteeId: index % 2 ? unit : otherUnit }),
        ]),
      ),
    )
    expect(new Set(groups.map(({ number }) => number)).size).toBe(12)
  })
})

describe('a group is saved whole or not at all', () => {
  it('one bad transaction saves nothing', async () => {
    const count = () => sql('SELECT count(*) FROM transaction_groups')
    const before = await count()
    await expectGraphQLError(
      createGroup([unitEntry('CHARGE', 100), unitEntry('CHARGE', 100, { description: null })]),
      'BAD_USER_INPUT',
    )
    expect(await count()).toEqual(before)
  })
})

describe('a group sent to the accountant', () => {
  async function sentGroup() {
    const group = await createGroup([unitEntry('CHARGE', 100)])
    await markSent(group.id)
    return { group, transaction: await firstId(group) }
  }

  it('is refused by the API and still can be reversed', async () => {
    const { group } = await sentGroup()
    await expectGraphQLError(deleteGroup(group.id), 'CONFLICT', /sent to the accountant/)
    expect(await changeIn('units', unit, () => reverse(group.id))).toEqual([-100, 0])
  })

  it('cannot change in the database', async () => {
    const { group, transaction } = await sentGroup()
    const locked = /sent to the accountant and cannot change/
    for (const statement of [
      "UPDATE transaction_groups SET description = 'x' WHERE id = $1",
      'UPDATE transaction_groups SET sent_to_accountant_at = NULL WHERE id = $1',
      'DELETE FROM transaction_groups WHERE id = $1',
    ]) {
      await expectRefused(sql(statement, [group.id]), locked)
    }
    for (const statement of [
      'UPDATE transactions SET amount_cents = 5 WHERE id = $1',
      'DELETE FROM transactions WHERE id = $1',
    ]) {
      await expectRefused(sql(statement, [transaction]), locked)
    }
    await expectRefused(rawTransaction(group.id), locked)
  })

  it('only loses the links to a deleted user or person', async () => {
    const user = await add.user()
    const person = await add.person()
    const group = await rawGroup({ created_by_id: user })
    const transaction = await rawTransaction(group, { person_id: person })
    await markSent(group)
    await expectRefused(
      sql('UPDATE transaction_groups SET created_by_id = $2 WHERE id = $1', [group, admin]),
      /cannot change/,
    )
    await sql('DELETE FROM users WHERE id = $1', [user])
    await sql('DELETE FROM people WHERE id = $1', [person])
    expect(
      await sql('SELECT created_by_id FROM transaction_groups WHERE id = $1', [group]),
    ).toEqual([{ created_by_id: null }])
    expect(await sql('SELECT person_id FROM transactions WHERE id = $1', [transaction])).toEqual([
      { person_id: null },
    ])
  })
})

describe('reversals', () => {
  it('happen once, and are not reversed themselves', async () => {
    const group = await createGroup([unitEntry('CHARGE', 100)])
    const reversal = await reverse(group.id)
    await expectRefused(rawGroup({ reverses_group_id: group.id }), 'reverses_group_id')
    await expectRefused(rawGroup({ reverses_group_id: reversal.id }), /cannot be reversed/)
    const id = '00000000-0000-4000-8000-000000000001'
    await expectRefused(
      rawGroup({ id, reverses_group_id: id }),
      'transaction_groups_reverses_check',
    )
  })

  it('lock what they reverse, and stay reversals', async () => {
    const group = await createGroup([unitEntry('CHARGE', 100)])
    const reversal = await reverse(group.id)
    await expectRefused(
      sql('UPDATE transactions SET amount_cents = 5 WHERE group_id = $1', [group.id]),
      /was reversed and cannot change/,
    )
    await expectRefused(
      sql('UPDATE transaction_groups SET reverses_group_id = NULL WHERE id = $1', [reversal.id]),
      /start or stop being a reversal/,
    )
  })

  it('are the only groups with negative amounts, and have no others', async () => {
    const group = await createGroup([unitEntry('CHARGE', 100)])
    await expectRefused(rawTransaction(group.id, { amount_cents: -5 }), /Amounts are negative/)
    const reversal = await rawGroup({ reverses_group_id: group.id })
    await expectRefused(rawTransaction(reversal, { amount_cents: 5 }), /Amounts are negative/)
    await rawTransaction(reversal, { amount_cents: -5 })
  })
})

describe('a transaction', () => {
  it.each([
    ['of 0', { amount_cents: 0 }, 'transactions_amount_check'],
    ['a charge without a description', { description: null }, 'transactions_description_check'],
    ['a charge with a blank description', { description: ' ' }, 'transactions_description_check'],
    ['for an unknown unit', { transactee_id: '00000000-0000-4000-8000-000000000002' }, 'no unit'],
    [
      'for an unknown project',
      { transactee_type: 'PROJECT', transactee_id: '00000000-0000-4000-8000-000000000002' },
      'no project',
    ],
  ])('is refused: %s', async (_case, values, rule) => {
    await expectRefused(rawTransaction(await rawGroup(), values), rule)
  })

  it('has a vendor only on a project', async () => {
    const group = await rawGroup()
    await expectRefused(rawTransaction(group, { vendor_id: vendor }), 'transactions_vendor_check')
  })

  it('can be a payment without a description', async () => {
    await rawTransaction(await rawGroup(), { kind: 'PAYMENT', description: null })
  })
})

describe('a payment applies only to', () => {
  const pay = async (applies_to_id: string, values: object = {}) =>
    rawTransaction(await rawGroup(), { kind: 'PAYMENT', applies_to_id, ...values })
  const wrong = /only apply to a charge of the same unit or project/

  it('a charge of the same unit or project', async () => {
    const charge = await rawTransaction(await rawGroup())
    const payment = await pay(charge)
    await expectRefused(pay(payment), wrong)
    await expectRefused(pay(charge, { transactee_id: otherUnit }), wrong)
    await expectRefused(pay(charge, { transactee_type: 'PROJECT', transactee_id: project }), wrong)
    await expectRefused(pay(charge, { kind: 'CHARGE' }), wrong)
  })

  it('a charge that then stays as it is', async () => {
    const charge = await rawTransaction(await rawGroup())
    await pay(charge)
    await expectRefused(
      sql('UPDATE transactions SET transactee_id = $2 WHERE id = $1', [charge, otherUnit]),
      /cannot become something else/,
    )
    await expectRefused(sql('DELETE FROM transactions WHERE id = $1', [charge]), 'applies_to_id')
  })

  it('a charge nobody deletes meanwhile', async () => {
    const group = await createGroup([unitEntry('CHARGE', 100)])
    const appliesToId = await firstId(group)
    const results = await Promise.allSettled([
      deleteGroup(group.id),
      createGroup([unitEntry('PAYMENT', 100, { appliesToId })]),
    ])
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
  })
})

describe('records with transactions stay', () => {
  it.each([
    ['units', () => unit, 'This unit has transactions'],
    ['projects', () => project, 'This project has transactions'],
    ['vendors', () => vendor, 'transactions_vendor_id_fkey'],
    ['funding_directives', () => directive, 'transactions_funding_directive_id_fkey'],
  ] as const)('%s', async (table, id, rule) => {
    await createGroup([unitEntry('CHARGE', 100), projectEntry('CHARGE', 100)])
    await expectRefused(sql(`DELETE FROM ${table} WHERE id = $1`, [id()]), rule)
  })

  it('and a project keeps the funding its transactions use', async () => {
    await createGroup([projectEntry('CHARGE', 100)])
    await expectGraphQLError(
      run(
        fundingMutations.setProjectFunding,
        {},
        { projectId: project, fundingDirectiveIds: [] },
        context,
      ),
      'CONFLICT',
    )
  })

  it('a funding directive has a positive amount', async () => {
    await expectRefused(
      insert('funding_directives', { name: 'None', amount_cents: 0 }),
      'funding_directives_amount_check',
    )
  })
})
