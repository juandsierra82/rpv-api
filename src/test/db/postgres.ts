import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'pg'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  interface ProvidedContext {
    /** The folder of the temporary server's socket. */
    postgresDir: string
  }
}

export const TEST_USER = 'test'
/** A database with every migration applied, which each test file copies. */
export const MIGRATED = 'migrated'

const migrationsDir = new URL('../../../prisma/migrations/', import.meta.url)

/** The SQL of every migration, oldest first. */
export const migrations = () =>
  readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort()
    .map((name) => ({
      name,
      sql: readFileSync(new URL(`${name}/migration.sql`, migrationsDir), 'utf8'),
    }))

/** PG_BIN, or Postgres 16 (production's version) where Debian and Ubuntu install it, or the PATH. */
function program(name: string): string {
  const folder = process.env.PG_BIN ?? '/usr/lib/postgresql/16/bin'
  const file = path.join(folder, name)
  if (existsSync(file)) return file
  if (process.env.PG_BIN) throw new Error(`There is no ${name} in PG_BIN (${folder}).`)
  return name
}

async function runSql(host: string, database: string, statements: string[]) {
  const client = new Client({ host, user: TEST_USER, database })
  await client.connect()
  try {
    for (const statement of statements) await client.query(statement)
  } finally {
    await client.end()
  }
}

/**
 * Starts an empty Postgres in a temporary folder before the tests, and deletes it after them. It
 * listens only on a socket in that folder and never reads DATABASE_URL, so it can't reach other data.
 */
export default async function startPostgres(project: TestProject) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rpv-test-db-'))
  const remove = () => {
    rmSync(dir, { recursive: true, force: true })
  }
  const data = path.join(dir, 'data')
  try {
    execFileSync(program('initdb'), ['-D', data, '-U', TEST_USER, '-A', 'trust', '-E', 'UTF8'], {
      stdio: ['ignore', 'ignore', 'inherit'],
    })
  } catch (error) {
    remove()
    throw new Error('Could not create the test database. Install Postgres 16 or set PG_BIN.', {
      cause: error,
    })
  }

  let output = ''
  const server = spawn(
    program('postgres'),
    ['-D', data, '-k', dir, '-c', 'listen_addresses=', '-c', 'fsync=off'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  server.stderr.on('data', (chunk: Buffer) => {
    output += chunk.toString()
  })
  const stopped = new Promise<void>((resolve) => {
    server.once('exit', () => {
      resolve()
    })
  })
  const stopNow = () => {
    server.kill('SIGQUIT')
    remove()
  }
  process.once('exit', stopNow)

  const stop = async () => {
    server.kill('SIGQUIT')
    await stopped
    process.off('exit', stopNow)
    remove()
  }

  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await runSql(dir, 'postgres', [`CREATE DATABASE ${MIGRATED}`])
        break
      } catch (error) {
        if (attempt === 100 || server.exitCode !== null) {
          throw new Error(`The test database did not start.\n${output}`, { cause: error })
        }
        await wait(100)
      }
    }
    await runSql(
      dir,
      MIGRATED,
      migrations().map(({ sql }) => sql),
    )
  } catch (error) {
    await stop()
    throw error
  }

  project.provide('postgresDir', dir)
  return stop
}
