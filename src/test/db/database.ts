import { randomUUID } from 'node:crypto'
import { Client, Pool, type PoolClient, type QueryResultRow } from 'pg'
import { afterAll, beforeAll, expect, inject } from 'vitest'
import { createPrismaClient } from '../../db/prisma.ts'
import { mockContext, type MockPrisma } from '../helpers.ts'
import { MIGRATED, TEST_USER } from './postgres.ts'

export const day = (value: string) => new Date(`${value}T00:00:00.000Z`)

/**
 * A new database for the test file that calls it, dropped after its tests. A copy of the migrated
 * one, or an empty one from `template1`. Changes are really saved, because some rules are only
 * checked then.
 */
export function testDatabase(template = MIGRATED) {
  const host = inject('postgresDir')
  const name = `test_${randomUUID().replaceAll('-', '')}`
  const url = `postgresql://${TEST_USER}@localhost/${name}?host=${encodeURIComponent(host)}`
  const pool = new Pool({ host, user: TEST_USER, database: name })
  const prisma = createPrismaClient(url, false)

  const onServer = async (statement: string) => {
    const client = new Client({ host, user: TEST_USER, database: 'postgres' })
    await client.connect()
    try {
      await client.query(statement)
    } finally {
      await client.end()
    }
  }
  beforeAll(() => onServer(`CREATE DATABASE ${name} TEMPLATE ${template}`))
  afterAll(async () => {
    await prisma.$disconnect()
    await pool.end()
    await onServer(`DROP DATABASE ${name}`)
  })

  const sql = async <Row extends QueryResultRow = QueryResultRow>(
    text: string,
    params: unknown[] = [],
    client: Pool | PoolClient = pool,
  ): Promise<Row[]> => (await client.query<Row>(text, params)).rows

  /** Adds a row past the API and Prisma, so only the database's own rules apply. Returns its id. */
  const insert = async (table: string, values: Record<string, unknown>): Promise<string> => {
    const row: Record<string, unknown> = { id: randomUUID(), updated_at: new Date(), ...values }
    const columns = Object.keys(row)
    const places = columns.map((_column, index) => `$${index + 1}`)
    await sql(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${places.join(', ')})`,
      Object.values(row),
    )
    return String(row.id)
  }

  let count = 0
  const next = () => String(++count)
  const add = {
    building: () =>
      insert('buildings', { name: 'Palms', street: '1 St', city: 'Miami', state: 'FL', zip: '1' }),
    unit: (building_id: string) => insert('units', { building_id, number: next(), floor: 1 }),
    person: () => insert('people', { name: `Person ${next()}` }),
    user: () => insert('users', { email: `user${next()}@example.com`, is_admin: true }),
    project: (building_id: string, values: object = {}) =>
      insert('projects', {
        building_id,
        slug: `project-${next()}`,
        name: 'Project',
        summary: 'Work',
        ...values,
      }),
    vendor: () => insert('vendors', { name: `Vendor ${next()}` }),
    directive: () => insert('funding_directives', { name: `Fund ${next()}`, amount_cents: 100 }),
    tag: () => insert('tags', { name: `Tag ${next()}` }),
    document: (values: object = {}) =>
      insert('documents', {
        namespace_prefix: 'docs',
        kind: 'LINK',
        title: `Document ${next()}`,
        url: 'https://example.com',
        ...values,
      }),
  }

  return { url, pool, prisma, sql, insert, add }
}

export type TestDatabase = ReturnType<typeof testDatabase>

/** A resolver context on the real database, as the given admin. */
export const adminContext = ({ prisma }: TestDatabase, id: string) =>
  mockContext(prisma as unknown as MockPrisma, {
    currentUser: { id, name: 'Admin', email: 'a@example.com', isAdmin: true, personId: null },
  })

/** Expects the database to refuse: `rule` is part of the message, e.g. a constraint's name. */
export async function expectRefused(change: Promise<unknown>, rule: string | RegExp) {
  await expect(change).rejects.toThrow(rule)
}
