// Opens psql on the database in DATABASE_URL (run with `yarn db:psql`).
import { spawnSync } from 'node:child_process'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env first.')
  process.exit(1)
}

// psql does not understand Prisma's ?schema= parameter, so drop the query string.
const connection = new URL(url)
connection.search = ''

const result = spawnSync('psql', [connection.toString(), ...process.argv.slice(2)], {
  stdio: 'inherit',
})
process.exit(result.status ?? 1)
