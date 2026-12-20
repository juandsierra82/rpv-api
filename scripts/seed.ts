import { readFileSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { env } from '../src/config/env.ts'
import { createPrismaClient } from '../src/db/prisma.ts'
import type { DocumentKind, ResidentType } from '../src/generated/prisma/client.ts'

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

interface SeedDocument {
  namespacePrefix: string
  kind: DocumentKind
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
  isBoard?: boolean
  maxHolders?: number
  sortOrder?: number
}

interface SeedRoleAssignment {
  person: string
  /** A role `code`. */
  role: string
  /** YYYY-MM-DD */
  serviceStart?: string
  serviceEnd?: string
}

interface SeedData {
  people: SeedPerson[]
  units: SeedUnit[]
  documents: SeedDocument[]
  users: SeedUser[]
  roles?: SeedRole[]
  roleAssignments?: SeedRoleAssignment[]
}

const date = (value: string | undefined) => (value ? new Date(`${value}T00:00:00.000Z`) : null)

const file = process.argv[2]
if (!file) {
  console.error('Usage: yarn db:seed <seed file.json>')
  process.exit(1)
}
const data = JSON.parse(readFileSync(file, 'utf8')) as SeedData
const prisma = createPrismaClient(env.databaseUrl, false)

try {
  const counts = {
    units: await prisma.unit.count(),
    people: await prisma.person.count(),
    users: await prisma.user.count(),
    documents: await prisma.document.count(),
    roles: await prisma.role.count(),
  }
  const filled = Object.entries(counts).filter(([, count]) => count > 0)
  if (filled.length > 0) {
    const list = filled.map(([table, count]) => `${table} (${String(count)})`).join(', ')
    throw new Error(
      `Refusing to seed: these tables already have rows: ${list}. Run yarn db:reset first.`,
    )
  }

  await prisma.$transaction(
    async (tx) => {
      const personIds = new Map<string, string>()
      const personId = (key: string): string => {
        const id = personIds.get(key)
        if (!id) throw new Error(`Unknown person key "${key}" in ${file}.`)
        return id
      }

      for (const person of data.people) {
        if (personIds.has(person.key)) throw new Error(`Duplicate person key "${person.key}".`)
        const created = await tx.person.create({
          data: { name: person.name, phone: person.phone, email: person.email?.toLowerCase() },
        })
        personIds.set(person.key, created.id)
      }

      for (const unit of data.units) {
        const { id: unitId } = await tx.unit.create({
          data: { number: unit.number, floor: unit.floor },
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

      for (const assignment of data.roleAssignments ?? []) {
        const roleId = roleIds.get(assignment.role)
        if (!roleId) throw new Error(`Unknown role code "${assignment.role}" in ${file}.`)
        await tx.personRole.create({
          data: {
            personId: personId(assignment.person),
            roleId,
            serviceStart: date(assignment.serviceStart),
            serviceEnd: date(assignment.serviceEnd),
          },
        })
      }
    },
    { timeout: 60_000 },
  )

  console.log(
    `Seeded from ${file}: ${String(data.people.length)} people, ${String(data.units.length)} units, ` +
      `${String(data.documents.length)} documents, ${String(data.users.length)} users, ` +
      `${String(data.roles?.length ?? 0)} roles, ${String(data.roleAssignments?.length ?? 0)} role assignments.`,
  )
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await prisma.$disconnect()
}
