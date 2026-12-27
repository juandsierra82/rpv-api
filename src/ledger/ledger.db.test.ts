import type { PoolClient } from 'pg'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { fundingMutations } from '../graphql/resolvers/funding.ts'
import { Transaction, transactionMutations } from '../graphql/resolvers/transactions.ts'
import { transactionInclude } from '../graphql/transactionsByTransactee.ts'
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
  context = {
    ...adminContext(db, admin),
    fileStorage: {
      createUpload: () => Promise.reject(new Error('Not used')),
      exists: () => Promise.resolve(true),
      remove: () => Promise.resolve(),
    },
  }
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

const invoice = {
  title: 'Invoice',
  filePath: '/files/documents/0b6f4f43-3b0e-4f4e-9c1d-1f2a3b4c5d6e/invoice.pdf',
}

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
  ...(kind === 'CHARGE' && !('id' in fields) && { documents: [invoice] }),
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
    const bill = { resourceType: 'TRANSACTION' as const, resourceId: await firstId(deleted) }
    expect(await db.prisma.document.findMany({ where: bill })).toMatchObject([
      { title: 'Invoice', type: 'INVOICE', url: invoice.filePath },
    ])
    await expectGraphQLError(deleteGroup(deleted.id), 'CONFLICT', /documents/)
    await db.prisma.document.updateMany({ where: bill, data: { deletedAt: new Date() } })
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

describe('payment matches', () => {
  /** A raw charge or payment of the unit, in its own group. */
  const entry = async (kind: string, amount_cents: number, values: object = {}) =>
    rawTransaction(await rawGroup(), { kind, amount_cents, ...values })
  const match = (payment_id: string, charge_id: string, amount_cents: number) =>
    insert('payment_matches', { payment_id, charge_id, amount_cents })
  const matchesOf = (id: string) =>
    sql(
      `SELECT payment_id, charge_id, amount_cents FROM payment_matches
       WHERE $1 IN (payment_id, charge_id) ORDER BY amount_cents`,
      [id],
    )
  const setMatches = (paymentId: string, matches: object[]) =>
    run(transactionMutations.setPaymentMatches, {}, { paymentId, matches }, context)
  const read = async (id: string) => {
    const transaction = await db.prisma.transaction.findUniqueOrThrow({
      where: { id },
      include: transactionInclude,
    })
    const [paid, balance, unmatched] = await Promise.all(
      (['paidCents', 'balanceCents', 'unmatchedCents'] as const).map((field) =>
        run(Transaction[field], transaction, {}, context),
      ),
    )
    return { paid, balance, unmatched }
  }
  const groupOf = async (id: string) =>
    (await sql<{ group_id: string }>('SELECT group_id FROM transactions WHERE id = $1', [id]))[0]
      ?.group_id ?? ''

  it('a payment made ahead can cover a later charge, even once sent', async () => {
    const payment = await createGroup([unitEntry('PAYMENT', 500)])
    await markSent(payment.id)
    const paymentId = await firstId(payment)
    expect(await read(paymentId)).toEqual({ paid: null, balance: null, unmatched: 500 })
    const charge = await createGroup([unitEntry('CHARGE', 300)])
    await markSent(charge.id)
    const chargeId = await firstId(charge)

    expect(
      await changeIn('units', unit, () => setMatches(paymentId, [{ chargeId, amountCents: 300 }])),
    ).toEqual([0, 0])
    expect(await read(chargeId)).toEqual({ paid: 300, balance: 0, unmatched: null })
    expect(await read(paymentId)).toMatchObject({ unmatched: 200 })
    await setMatches(paymentId, [])
    expect(await read(chargeId)).toMatchObject({ paid: 0, balance: 300 })
  })

  it('a wrong charge, paid and sent, can be corrected and the payment moved', async () => {
    const wrong = await createGroup([unitEntry('CHARGE', 500)])
    const wrongId = await firstId(wrong)
    const payment = await createGroup([unitEntry('PAYMENT', 500, { appliesToId: wrongId })])
    const paymentId = await firstId(payment)
    await markSent(wrong.id)
    await markSent(payment.id)

    await reverse(wrong.id)
    expect(await matchesOf(paymentId)).toEqual([])
    expect(await read(wrongId)).toMatchObject({ paid: 0, balance: 0 })
    expect(await read(paymentId)).toMatchObject({ unmatched: 500 })

    const right = await firstId(await createGroup([unitEntry('CHARGE', 450)]))
    await setMatches(paymentId, [{ chargeId: right, amountCents: 450 }])
    expect(await read(right)).toMatchObject({ paid: 450, balance: 0 })
    expect(await read(paymentId)).toMatchObject({ unmatched: 50 })
  })

  it('a reversed payment no longer pays its charge', async () => {
    const chargeId = await firstId(await createGroup([unitEntry('CHARGE', 500)]))
    const payment = await createGroup([unitEntry('PAYMENT', 500, { appliesToId: chargeId })])
    expect(await read(chargeId)).toMatchObject({ balance: 0 })
    await reverse(payment.id)
    expect(await read(chargeId)).toMatchObject({ paid: 0, balance: 500 })
    expect(await read(await firstId(payment))).toMatchObject({ unmatched: 0 })
  })

  it('follow edits of the group: kept when omitted, replaced or removed when given', async () => {
    const [a = '', b = ''] = await idsOf(
      await createGroup([unitEntry('CHARGE', 300), unitEntry('CHARGE', 300)]),
    )
    const group = await createGroup([unitEntry('PAYMENT', 500, { appliesToId: a })])
    const id = await firstId(group)
    const matched = [{ payment_id: id, charge_id: a, amount_cents: 300 }]
    expect(await matchesOf(id)).toEqual(matched)
    await updateGroup(group.id, [unitEntry('PAYMENT', 400, { id })])
    expect(await matchesOf(id)).toEqual(matched)
    await expectGraphQLError(
      updateGroup(group.id, [unitEntry('PAYMENT', 299, { id })]),
      'CONFLICT',
      /already matched/,
    )
    await updateGroup(group.id, [unitEntry('PAYMENT', 200, { id, appliesToId: b })])
    expect(await matchesOf(id)).toEqual([{ payment_id: id, charge_id: b, amount_cents: 200 }])
    await updateGroup(group.id, [unitEntry('PAYMENT', 200, { id, appliesToId: null })])
    expect(await matchesOf(id)).toEqual([])
  })

  it('are only between a payment and a charge of the same unit or project', async () => {
    const charge = await entry('CHARGE', 100)
    const payment = await entry('PAYMENT', 100)
    const wrong = /only be matched to a charge of the same unit or project/
    await expectRefused(match(charge, payment, 10), wrong)
    await expectRefused(match(payment, payment, 10), wrong)
    await expectRefused(
      match(payment, await entry('CHARGE', 100, { transactee_id: otherUnit }), 10),
      wrong,
    )
    const ofProject = { transactee_type: 'PROJECT', transactee_id: project }
    await expectRefused(match(payment, await entry('CHARGE', 100, ofProject), 10), wrong)
    const unknown = '00000000-0000-4000-8000-000000000003'
    await expectRefused(match(payment, unknown, 10), 'payment_matches_charge_id_fkey')
    await expectRefused(match(unknown, charge, 10), 'payment_matches_payment_id_fkey')
  })

  it('never add up to more than the payment or the charge', async () => {
    const [charge, other, payment, second] = await Promise.all([
      entry('CHARGE', 100),
      entry('CHARGE', 500),
      entry('PAYMENT', 150),
      entry('PAYMENT', 500),
    ])
    await expectRefused(match(payment, charge, 0), 'payment_matches_amount_check')
    await expectRefused(match(payment, charge, 101), /charge cannot be matched for more/)
    await match(payment, charge, 90)
    await expectRefused(match(payment, charge, 5), 'payment_matches_payment_id_charge_id_key')
    await expectRefused(match(payment, other, 61), /payment cannot be matched for more/)
    await expectRefused(match(second, charge, 11), /charge cannot be matched for more/)
    await match(payment, other, 60)
    await match(second, charge, 10)
    await expectRefused(
      sql('UPDATE payment_matches SET amount_cents = 11 WHERE payment_id = $1', [second]),
      /charge cannot be matched for more/,
    )
  })

  it('not even when two are saved at once', async () => {
    const charge = await entry('CHARGE', 100)
    const results = await Promise.allSettled(
      (await Promise.all([entry('PAYMENT', 100), entry('PAYMENT', 100)])).map((payment) =>
        match(payment, charge, 60),
      ),
    )
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  describe('hold their records until saved', () => {
    /** Runs `change` in an open transaction, then checks which rows it keeps others from locking. */
    async function whileChanging(
      change: (client: PoolClient) => Promise<unknown>,
      check: () => Promise<void>,
    ) {
      const client = await db.pool.connect()
      try {
        await client.query('BEGIN')
        await change(client)
        await check()
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    }
    const lock = (table: string, id: string, strength: string) =>
      sql(`SELECT 1 FROM ${table} WHERE id = $1 FOR ${strength} NOWAIT`, [id])
    const busy = /could not obtain lock/

    it('a match: both transactions and their groups', async () => {
      const charge = await entry('CHARGE', 100)
      const payment = await entry('PAYMENT', 100)
      await whileChanging(
        (client) =>
          client.query(
            `INSERT INTO payment_matches (id, payment_id, charge_id, amount_cents, updated_at)
             VALUES (gen_random_uuid(), $1, $2, 60, now())`,
            [payment, charge],
          ),
        async () => {
          for (const id of [charge, payment]) {
            await expectRefused(lock('transactions', id, 'NO KEY UPDATE'), busy)
            await expectRefused(
              lock('transaction_groups', await groupOf(id), 'NO KEY UPDATE'),
              busy,
            )
          }
        },
      )
    })

    it('a reversal: the group it reverses', async () => {
      const group = await groupOf(await entry('CHARGE', 100))
      await whileChanging(
        (client) =>
          client.query(
            `INSERT INTO transaction_groups (id, date, description, reverses_group_id, updated_at)
             VALUES (gen_random_uuid(), '2027-02-01', 'Reversal', $1, now())`,
            [group],
          ),
        () => expectRefused(lock('transaction_groups', group, 'SHARE'), busy),
      )
    })
  })

  it('are refused on a reversed charge or payment, and on a reversal', async () => {
    const charge = await entry('CHARGE', 100)
    const payment = await entry('PAYMENT', 100)
    const reversedCharge = await entry('CHARGE', 100)
    const reversal = await firstId(await reverse(await groupOf(reversedCharge)))
    const wrong = /neither can be reversed/
    await expectRefused(match(payment, reversedCharge, 10), wrong)
    await expectRefused(match(payment, reversal, 10), wrong)
    await reverse(await groupOf(payment))
    await expectRefused(match(payment, charge, 10), wrong)
  })

  it('hold their charge and payment as they are', async () => {
    const charge = await entry('CHARGE', 100)
    const payment = await entry('PAYMENT', 100)
    await match(payment, charge, 80)
    const change = (id: string, set: string) =>
      sql(`UPDATE transactions SET ${set} WHERE id = $1`, [id])
    const held = /cannot become something else, or less than what is matched/
    for (const id of [charge, payment]) {
      await expectRefused(change(id, `transactee_id = '${otherUnit}'`), held)
      await expectRefused(change(id, 'amount_cents = 79'), held)
      await change(id, 'amount_cents = 80')
    }
    await expectRefused(change(payment, "kind = 'CHARGE', description = 'x'"), held)
    await expectRefused(
      sql('DELETE FROM transactions WHERE id = $1', [charge]),
      'payment_matches_charge_id_fkey',
    )
    await sql('DELETE FROM transactions WHERE id = $1', [payment])
    expect(await matchesOf(charge)).toEqual([])
    await sql('DELETE FROM transactions WHERE id = $1', [charge])
  })

  it('go with a group that holds both the charge and its payment', async () => {
    const group = await createGroup([unitEntry('CHARGE', 100)])
    const [id = ''] = await idsOf(group)
    await updateGroup(group.id, [
      unitEntry('CHARGE', 100, { id }),
      unitEntry('PAYMENT', 100, { appliesToId: id }),
    ])
    expect(await matchesOf(id)).toHaveLength(1)
    await deleteGroup(group.id)
    expect(await matchesOf(id)).toEqual([])
  })

  it('keep a charge that another payment covers from being deleted meanwhile', async () => {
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
