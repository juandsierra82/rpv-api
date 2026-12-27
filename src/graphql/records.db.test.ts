import { beforeAll, describe, expect, it } from 'vitest'
import { adminContext, expectRefused, testDatabase } from '../test/db/database.ts'
import { expectGraphQLError, run } from '../test/helpers.ts'
import { findAuthUser } from '../auth/authService.ts'
import { documentMutations } from './resolvers/documents.ts'
import { accessFields, inviteMutations } from './resolvers/invites.ts'
import { transactionMutations } from './resolvers/transactions.ts'
import { userMutations } from './resolvers/users.ts'

const db = testDatabase()
const { sql, insert, add } = db
const UNKNOWN = '00000000-0000-4000-8000-000000000000'

let building: string
let admin: string
let context: ReturnType<typeof adminContext>
beforeAll(async () => {
  building = await add.building()
  admin = await add.user()
  context = adminContext(db, admin)
})

async function transaction() {
  const group = await insert('transaction_groups', { date: '2027-01-15', description: 'Bill' })
  const id = await insert('transactions', {
    group_id: group,
    transactee_type: 'PROJECT',
    transactee_id: await add.project(building),
    kind: 'CHARGE',
    amount_cents: 100,
    description: 'Bill',
  })
  return { group, id }
}

describe('notes', () => {
  const note = (notable_id: string, values: object = {}) =>
    insert('notes', { notable_type: 'PROJECT', notable_id, user_id: admin, body: 'Hi', ...values })

  it('need a project that exists, an author and a text', async () => {
    const project = await add.project(building)
    await expectRefused(note(UNKNOWN), /There is no project/)
    await expectRefused(note(project, { user_id: UNKNOWN }), 'notes_user_id_fkey')
    await expectRefused(note(project, { user_id: null }), 'user_id')
    await expectRefused(note(project, { body: ' ' }), 'notes_body_check')
    const id = await note(project)
    await expectRefused(
      sql('UPDATE notes SET notable_id = $2 WHERE id = $1', [id, UNKNOWN]),
      /There is no project/,
    )
  })

  it("go with their project, and other projects' notes stay", async () => {
    const project = await add.project(building)
    const other = await note(await add.project(building))
    const id = await note(project)
    await sql('DELETE FROM projects WHERE id = $1', [project])
    expect(await sql('SELECT id FROM notes WHERE id IN ($1, $2)', [id, other])).toEqual([
      { id: other },
    ])
  })

  it('keep their author', async () => {
    const author = await add.user()
    await note(await add.project(building), { user_id: author })
    await expectGraphQLError(
      run(userMutations.deleteUser, {}, { id: author }, context),
      'CONFLICT',
      /notes/,
    )
  })
})

describe('tags', () => {
  it('have a name, unique whatever its case', async () => {
    await insert('tags', { name: 'Roof' })
    await expectRefused(insert('tags', { name: 'ROOF' }), 'tags_name_key')
    await expectRefused(insert('tags', { name: ' ' }), 'tags_name_check')
  })

  it('go on exactly one record per tagging, once each', async () => {
    const tag_id = await add.tag()
    const project_id = await add.project(building)
    const vendor_id = await add.vendor()
    const document_id = await add.document()
    const { id: transaction_id } = await transaction()
    const rule = 'taggings_one_record_check'
    await expectRefused(insert('taggings', { tag_id }), rule)
    await expectRefused(insert('taggings', { tag_id, project_id, vendor_id }), rule)
    for (const owner of [{ project_id }, { vendor_id }, { document_id }, { transaction_id }]) {
      await insert('taggings', { tag_id, ...owner })
      await expectRefused(insert('taggings', { tag_id, ...owner }), /taggings_.*_tag_id_key/)
    }
  })

  it('stay while used, and taggings go with their record', async () => {
    const tag_id = await add.tag()
    const project_id = await add.project(building)
    await insert('taggings', { tag_id, project_id })
    const remove = () => sql('DELETE FROM tags WHERE id = $1', [tag_id])
    await expectRefused(remove(), 'taggings_tag_id_fkey')
    await sql('DELETE FROM projects WHERE id = $1', [project_id])
    await remove()
  })

  it('go on transactions already sent', async () => {
    const { group, id } = await transaction()
    await run(transactionMutations.markTransactionGroupsSent, {}, { ids: [group] }, context)
    await insert('taggings', { tag_id: await add.tag(), transaction_id: id })
  })
})

describe('documents', () => {
  it('have a resource type and id together, and a valid folder', async () => {
    const half = { resource_type: 'PROJECT' }
    await expectRefused(add.document(half), 'documents_resource_check')
    await expectRefused(add.document({ resource_id: UNKNOWN }), 'documents_resource_check')
    await expectRefused(
      add.document({ namespace_prefix: 'Board Minutes' }),
      'documents_namespace_prefix_check',
    )
  })

  it("keep their transaction, and a deleted document doesn't", async () => {
    const { group, id } = await transaction()
    const document = (await run(
      documentMutations.createDocument,
      {},
      {
        input: {
          namespacePrefix: 'receipts',
          kind: 'LINK',
          title: 'Receipt',
          url: 'https://example.com/r',
          resourceType: 'TRANSACTION',
          resourceId: id,
        },
      },
      context,
    )) as { id: string }
    const deleteGroup = () =>
      run(transactionMutations.deleteTransactionGroup, {}, { id: group }, context)
    await expectGraphQLError(deleteGroup(), 'CONFLICT', /documents/)
    await run(documentMutations.deleteDocument, {}, { id: document.id }, context)
    await deleteGroup()
  })
})

describe('committees and roles', () => {
  const committee = (values: object) =>
    insert('committees', {
      building_id: building,
      type: 'BOARD',
      name: 'Board',
      description: 'Board',
      start_date: '2027-01-01',
      ...values,
    })
  const role = (values: object) =>
    insert('roles', {
      code: 'MEMBER',
      name: 'Member',
      description: 'Member',
      committee_type: 'BOARD',
      ...values,
    })

  it('have dates in order and at least one seat', async () => {
    await expectRefused(committee({ end_date: '2026-01-01' }), 'committees_dates_check')
    await expectRefused(committee({ max_members: 0 }), 'committees_max_members_check')
    await expectRefused(role({ code: 'lower case' }), 'roles_code_check')
    await expectRefused(role({ max_holders: 0 }), 'roles_max_holders_check')
    const member = {
      committee_id: await committee({}),
      role_id: await role({}),
      person_id: await add.person(),
      start_date: '2027-02-01',
      end_date: '2027-01-01',
    }
    await expectRefused(insert('committee_members', member), 'committee_members_dates_check')
  })
})

describe('vendor credentials', () => {
  it('have dates in order and no negative coverage', async () => {
    const credential = { vendor_id: await add.vendor(), type: 'INSURANCE', name: 'Liability' }
    await expectRefused(
      insert('vendor_credentials', {
        ...credential,
        issued_date: '2027-02-01',
        expires_date: '2027-01-01',
      }),
      'vendor_credentials_dates_check',
    )
    await expectRefused(
      insert('vendor_credentials', { ...credential, coverage_cents: -1 }),
      'vendor_credentials_coverage_check',
    )
  })
})

describe('access', () => {
  /** An invited person who has signed in and written a note. */
  async function member() {
    const personId = await add.person()
    const email = `${personId}@example.com`
    const id = await insert('users', {
      email,
      person_id: personId,
      invite_sent_at: '2027-01-02T15:00:00Z',
    })
    await db.prisma.userIdentity.create({ data: { userId: id, sub: personId } })
    const project = await add.project(building)
    await insert('notes', { notable_type: 'PROJECT', notable_id: project, user_id: id, body: 'Hi' })
    return { personId, id, email }
  }
  const account = (id: string) =>
    sql('SELECT invite_sent_at, deactivated_at, deactivated_by_id FROM users WHERE id = $1', [id])
  const access = (id: string) => run(accessFields.access, { id }, {}, context)

  it('removing it stops the sign-in and keeps the account; restoring it undoes that', async () => {
    const { personId, id, email } = await member()
    const before = await account(id)
    expect(before).toMatchObject([{ deactivated_at: null, deactivated_by_id: null }])

    await run(inviteMutations.removeAccess, {}, { personId }, context)
    expect(await account(id)).toEqual([
      {
        invite_sent_at: before[0]?.invite_sent_at as unknown,
        deactivated_at: expect.any(Date) as Date,
        deactivated_by_id: admin,
      },
    ])
    expect(await access(personId)).toMatchObject({
      status: 'DEACTIVATED',
      invitedAt: expect.any(Date) as Date,
      deactivatedBy: { id: admin },
    })
    expect(await findAuthUser(db.prisma, { id })).toBeNull()
    expect(await findAuthUser(db.prisma, { email })).toBeNull()
    expect(await sql('SELECT 1 FROM notes WHERE user_id = $1', [id])).toHaveLength(1)
    expect(await sql('SELECT 1 FROM user_identities WHERE user_id = $1', [id])).toHaveLength(1)

    await run(inviteMutations.restoreAccess, {}, { personId }, context)
    expect(await account(id)).toEqual(before)
    expect(await access(personId)).toMatchObject({ status: 'ACTIVE', deactivatedAt: null })
    expect(await findAuthUser(db.prisma, { id })).toMatchObject({ id })
  })

  it('stays as it was when Cognito fails', async () => {
    const { personId, id } = await member()
    const fail = () => Promise.reject(new Error('Cognito down'))
    const failing = {
      ...context,
      cognitoAdmin: { invite: fail, resend: fail, disable: fail, enable: fail },
    }
    await expect(run(inviteMutations.removeAccess, {}, { personId }, failing)).rejects.toThrow(
      'Cognito down',
    )
    expect(await account(id)).toMatchObject([{ deactivated_at: null, deactivated_by_id: null }])
  })

  it('stays removed when the admin who removed it is deleted', async () => {
    const { personId, id } = await member()
    const other = await add.user()
    await run(inviteMutations.removeAccess, {}, { personId }, adminContext(db, other))
    await sql('DELETE FROM users WHERE id = $1', [other])
    expect(await account(id)).toMatchObject([
      { deactivated_at: expect.any(Date) as Date, deactivated_by_id: null },
    ])
  })
})
