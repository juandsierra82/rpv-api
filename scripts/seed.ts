import { readFileSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { env } from '../src/config/env.ts'
import { createPrismaClient } from '../src/db/prisma.ts'
import type {
  CommitteeType,
  DocumentKind,
  DocumentType,
  Prisma,
  ResidentType,
} from '../src/generated/prisma/client.ts'
import {
  countProjectData,
  hasProjectData,
  seedProjects,
  type SeedProjectData,
} from './seedProjects.ts'

interface SeedPerson {
  /** Referenced by units and users in the same file. */
  key: string
  name: string
  phone?: string
  email?: string
}

interface SeedUnit {
  number: string
  floor: number
  owners: string[]
  residents: { person: string; type: ResidentType }[]
}

interface SeedBuilding {
  name: string
  street: string
  city: string
  state: string
  zip: string
  phone?: string
}

interface SeedDocument {
  namespacePrefix: string
  kind: DocumentKind
  /** Defaults to GENERAL. */
  type?: DocumentType
  title: string
  description?: string
  sortOrder?: number
  /** LINK documents. */
  url?: string
  /** FILE documents: copied from `source` (relative to the project root) to FILES_DIR/`storedAs`. */
  file?: { source: string; storedAs: string }
  sections?: { label: string; title: string; url: string }[]
}

interface SeedUser {
  email: string
  name?: string
  isAdmin: boolean
  person?: string
}

interface SeedRole {
  code: string
  name: string
  description: string
  committeeType: CommitteeType
  maxHolders?: number
  sortOrder?: number
}

interface SeedCommittee {
  type: CommitteeType
  name: string
  description: string
  /** YYYY-MM-DD */
  startDate: string
  endDate?: string
  maxMembers?: number
}

interface SeedCommitteeMember {
  /** The committee's type; with several periods of a type, also give committeeStart. */
  committee: CommitteeType
  committeeStart?: string
  person: string
  /** A role `code` of the committee's type. */
  role: string
  /** YYYY-MM-DD; omit for the committee's own dates. */
  startDate?: string
  endDate?: string
}

interface SeedBase {
  /** The building every unit, committee and project in the file belongs to. */
  building: SeedBuilding
  people: SeedPerson[]
  units: SeedUnit[]
  documents: SeedDocument[]
  users: SeedUser[]
  roles?: SeedRole[]
  committees?: SeedCommittee[]
  committeeMembers?: SeedCommitteeMember[]
}

/** The base data, project data, or both. Project data alone goes to the building already there. */
type SeedData = (SeedBase | { building?: undefined }) & SeedProjectData

const date = (value: string | undefined) => (value ? new Date(`${value}T00:00:00.000Z`) : null)

const file = process.argv[2]
if (!file) {
  console.error('Usage: yarn db:seed <seed file.json>')
  process.exit(1)
}
const data = JSON.parse(readFileSync(file, 'utf8')) as SeedData
const prisma = createPrismaClient(env.databaseUrl, false)

/** The building with its people, units, documents, users and committees. Returns its id. */
async function seedBase(tx: Prisma.TransactionClient, data: SeedBase): Promise<string> {
  const personIds = new Map<string, string>()
  const personId = (key: string): string => {
    const id = personIds.get(key)
    if (!id) throw new Error(`Unknown person key "${key}" in ${file}.`)
    return id
  }

  const { id: buildingId } = await tx.building.create({ data: data.building })

  for (const person of data.people) {
    if (personIds.has(person.key)) throw new Error(`Duplicate person key "${person.key}".`)
    const created = await tx.person.create({
      data: { name: person.name, phone: person.phone, email: person.email?.toLowerCase() },
    })
    personIds.set(person.key, created.id)
  }

  for (const unit of data.units) {
    const { id: unitId } = await tx.unit.create({
      data: { buildingId, number: unit.number, floor: unit.floor },
    })
    for (const owner of unit.owners) {
      await tx.unitOwner.create({ data: { unitId, personId: personId(owner) } })
    }
    for (const resident of unit.residents) {
      await tx.unitResident.create({
        data: { unitId, personId: personId(resident.person), type: resident.type },
      })
    }
  }

  for (const document of data.documents) {
    let url = document.url
    if (document.file) {
      const target = path.join(env.filesDir, document.file.storedAs)
      await mkdir(path.dirname(target), { recursive: true })
      await copyFile(document.file.source, target)
      url = `/files/${document.file.storedAs}`
    }
    if (!url) throw new Error(`Document "${document.title}" needs a url or a file.`)
    await tx.document.create({
      data: {
        namespacePrefix: document.namespacePrefix,
        kind: document.kind,
        type: document.type,
        title: document.title,
        description: document.description,
        sortOrder: document.sortOrder,
        url,
        sections: document.sections && {
          create: document.sections.map((section, index) => ({
            ...section,
            sortOrder: index + 1,
          })),
        },
      },
    })
  }

  for (const user of data.users) {
    await tx.user.create({
      data: {
        email: user.email.toLowerCase(),
        name: user.name,
        isAdmin: user.isAdmin,
        personId: user.person ? personId(user.person) : undefined,
      },
    })
  }

  const roleIds = new Map<string, string>()
  for (const role of data.roles ?? []) {
    const created = await tx.role.create({ data: role })
    roleIds.set(role.code, created.id)
  }

  const committees: { id: string; type: CommitteeType; startDate: string }[] = []
  for (const committee of data.committees ?? []) {
    const created = await tx.committee.create({
      data: {
        ...committee,
        buildingId,
        startDate: new Date(`${committee.startDate}T00:00:00.000Z`),
        endDate: date(committee.endDate),
      },
    })
    committees.push({ id: created.id, type: committee.type, startDate: committee.startDate })
  }

  // Seats are checked by the API's rules only when added through it; the seed trusts its file.
  for (const member of data.committeeMembers ?? []) {
    const matches = committees.filter(
      (committee) =>
        committee.type === member.committee &&
        (!member.committeeStart || committee.startDate === member.committeeStart),
    )
    if (matches.length !== 1) {
      throw new Error(
        `Committee member ${member.person}: ${String(matches.length)} ${member.committee} committees match. Give committeeStart.`,
      )
    }
    const roleId = roleIds.get(member.role)
    if (!roleId) throw new Error(`Unknown role code "${member.role}" in ${file}.`)
    await tx.committeeMember.create({
      data: {
        committeeId: matches[0]?.id ?? '',
        personId: personId(member.person),
        roleId,
        startDate: date(member.startDate),
        endDate: date(member.endDate),
      },
    })
  }
  return buildingId
}

async function onlyBuilding(tx: Prisma.TransactionClient): Promise<string> {
  const [building, ...others] = await tx.building.findMany({ select: { id: true }, take: 2 })
  if (!building || others.length > 0) {
    throw new Error(
      'Project data needs exactly one building in the database. Seed the base data first.',
    )
  }
  return building.id
}

try {
  const baseCounts = data.building && {
    units: await prisma.unit.count(),
    people: await prisma.person.count(),
    users: await prisma.user.count(),
    documents: await prisma.document.count(),
    roles: await prisma.role.count(),
    buildings: await prisma.building.count(),
  }
  const counts = { ...baseCounts, ...(hasProjectData(data) && (await countProjectData(prisma))) }
  const filled = Object.entries(counts).filter(([, count]) => count > 0)
  if (filled.length > 0) {
    const list = filled.map(([table, count]) => `${table} (${String(count)})`).join(', ')
    throw new Error(
      `Refusing to seed: these tables already have rows: ${list}. Run yarn db:reset first.`,
    )
  }

  await prisma.$transaction(
    async (tx) => {
      const buildingId = data.building ? await seedBase(tx, data) : await onlyBuilding(tx)
      await seedProjects(tx, data, buildingId)
    },
    { timeout: 60_000 },
  )

  const loaded = Object.entries(data).flatMap(([name, list]) =>
    Array.isArray(list) ? [`${String(list.length)} ${name}`] : [],
  )
  console.log(`Seeded from ${file}: ${loaded.join(', ')}.`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await prisma.$disconnect()
}
