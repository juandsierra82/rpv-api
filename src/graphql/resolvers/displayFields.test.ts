import { describe, expect, it } from 'vitest'
import { denyAll, mockContext, mockPrisma, mockRelation, run } from '../../test/helpers.ts'
import { Document } from './documents.ts'
import { Person } from './people.ts'
import { UnitTransaction } from './transactions.ts'
import { Unit } from './units.ts'

// Fields that save the frontend from knowing how the data is stored.

describe('Unit counts', () => {
  const unit = { id: 'u1' }

  it('ownerCount and residentCount count active people in one query', async () => {
    const prisma = mockPrisma()
    prisma.unit.findUniqueOrThrow.mockResolvedValue({ _count: { owners: 2, residents: 3 } })
    const context = mockContext(prisma)
    await expect(run(Unit.ownerCount, unit, {}, context)).resolves.toBe(2)
    await expect(run(Unit.residentCount, unit, {}, context)).resolves.toBe(3)
    expect(prisma.unit.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: 'u1' },
      select: {
        _count: {
          select: {
            owners: { where: { person: { archivedAt: null } } },
            residents: { where: { person: { archivedAt: null } } },
          },
        },
      },
    })
  })

  it('uses counts loaded with the unit, without a query', async () => {
    const prisma = mockPrisma()
    const loaded = { ...unit, _count: { owners: 1, residents: 4 } }
    await expect(run(Unit.ownerCount, loaded, {}, mockContext(prisma))).resolves.toBe(1)
    await expect(run(Unit.residentCount, loaded, {}, mockContext(prisma))).resolves.toBe(4)
    expect(prisma.unit.findUniqueOrThrow).not.toHaveBeenCalled()
  })

  it('tenantCount counts active residents whose type is TENANT', async () => {
    const prisma = mockPrisma()
    const residents = mockRelation(prisma.unit, 'residents', [{ id: 'r1' }, { id: 'r2' }])
    await expect(run(Unit.tenantCount, unit, {}, mockContext(prisma))).resolves.toBe(2)
    expect(residents).toHaveBeenCalledWith({
      where: { type: 'TENANT', person: { archivedAt: null } },
      select: { id: true },
    })
  })

  it('tenantCount is 0 when the unit is gone', async () => {
    const prisma = mockPrisma()
    mockRelation(prisma.unit, 'residents', null)
    await expect(run(Unit.tenantCount, unit, {}, mockContext(prisma))).resolves.toBe(0)
  })
})

describe('Unit.balanceStatus', () => {
  const unit = { id: 'u1' }

  it.each([
    [[{ kind: 'CHARGE', amountCents: 5000 }], 'OWES'],
    [[{ kind: 'PAYMENT', amountCents: 5000 }], 'CREDIT'],
    [
      [
        { kind: 'CHARGE', amountCents: 5000 },
        { kind: 'PAYMENT', amountCents: 5000 },
      ],
      'PAID_UP',
    ],
    [[], 'PAID_UP'],
  ])('%j is %s', async (entries, status) => {
    const prisma = mockPrisma()
    mockRelation(prisma.unit, 'transactions', entries)
    await expect(run(Unit.balanceStatus, unit, {}, mockContext(prisma))).resolves.toBe(status)
  })

  it('is null when the caller may not see the balance', async () => {
    const prisma = mockPrisma()
    await expect(
      run(Unit.balanceStatus, unit, {}, mockContext(prisma, { access: denyAll() })),
    ).resolves.toBeNull()
    expect(prisma.unit.findUnique).not.toHaveBeenCalled()
  })
})

describe('UnitTransaction.signedAmountCents', () => {
  it('is positive for a charge and negative for a payment', async () => {
    const context = mockContext(mockPrisma())
    await expect(
      run(UnitTransaction.signedAmountCents, { kind: 'CHARGE', amountCents: 1200 }, {}, context),
    ).resolves.toBe(1200)
    await expect(
      run(UnitTransaction.signedAmountCents, { kind: 'PAYMENT', amountCents: 1200 }, {}, context),
    ).resolves.toBe(-1200)
  })
})

describe('Person unit summaries', () => {
  const person = { id: 'p1' }
  const units = (...numbers: string[]) => numbers.map((number) => ({ unit: { number } }))

  it('ownedUnitNumbers lists owned units, sorted', async () => {
    const prisma = mockPrisma()
    const ownerships = mockRelation(prisma.person, 'ownerships', units('304', '203'))
    await expect(run(Person.ownedUnitNumbers, person, {}, mockContext(prisma))).resolves.toEqual([
      '203',
      '304',
    ])
    expect(ownerships).toHaveBeenCalledWith({ select: { unit: { select: { number: true } } } })
  })

  it('residenceUnitNumbers lists the units lived in, sorted, without repeats', async () => {
    const prisma = mockPrisma()
    const residences = mockRelation(prisma.person, 'residences', units('106', '101', '106'))
    await expect(
      run(Person.residenceUnitNumbers, person, {}, mockContext(prisma)),
    ).resolves.toEqual(['101', '106'])
    expect(residences).toHaveBeenCalledWith({ select: { unit: { select: { number: true } } } })
  })

  it('both are empty for an unknown person', async () => {
    const prisma = mockPrisma()
    prisma.person.findUnique.mockReturnValue({
      ownerships: () => Promise.resolve(null),
      residences: () => Promise.resolve(null),
    })
    const context = mockContext(prisma)
    await expect(run(Person.ownedUnitNumbers, person, {}, context)).resolves.toEqual([])
    await expect(run(Person.residenceUnitNumbers, person, {}, context)).resolves.toEqual([])
  })

  it('isOwner is true when the person owns a unit', async () => {
    const prisma = mockPrisma()
    mockRelation(prisma.person, 'ownerships', units('304'))
    await expect(run(Person.isOwner, person, {}, mockContext(prisma))).resolves.toBe(true)
    mockRelation(prisma.person, 'ownerships', [])
    await expect(run(Person.isOwner, person, {}, mockContext(prisma))).resolves.toBe(false)
  })

  it('isTenant is true when the person lives somewhere as a tenant', async () => {
    const prisma = mockPrisma()
    const residences = mockRelation(prisma.person, 'residences', [{ id: 'r1' }])
    await expect(run(Person.isTenant, person, {}, mockContext(prisma))).resolves.toBe(true)
    expect(residences).toHaveBeenCalledWith({
      where: { type: 'TENANT' },
      select: { id: true },
      take: 1,
    })
    mockRelation(prisma.person, 'residences', [])
    await expect(run(Person.isTenant, person, {}, mockContext(prisma))).resolves.toBe(false)
  })
})

describe('Document url and requiresSignIn', () => {
  const file = { url: '/files/bylaws/rules.pdf' }
  const link = { url: 'https://www.flsenate.gov/Laws/Statutes/2025/Chapter718' }

  it('turns a stored file path into a full URL on the API', async () => {
    const context = mockContext(mockPrisma(), { apiUrl: 'https://api.example.com' })
    await expect(run(Document.url, file, {}, context)).resolves.toBe(
      'https://api.example.com/files/bylaws/rules.pdf',
    )
  })

  it('leaves external links as they are', async () => {
    const context = mockContext(mockPrisma(), { apiUrl: 'https://api.example.com' })
    await expect(run(Document.url, link, {}, context)).resolves.toBe(link.url)
  })

  it('requiresSignIn is true only for files this API stores', async () => {
    const context = mockContext(mockPrisma())
    await expect(run(Document.requiresSignIn, file, {}, context)).resolves.toBe(true)
    await expect(run(Document.requiresSignIn, link, {}, context)).resolves.toBe(false)
    await expect(
      run(Document.requiresSignIn, { url: '/docs/public.pdf' }, {}, context),
    ).resolves.toBe(false)
  })
})
