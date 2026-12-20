import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client.ts'
import { log } from '../logging/requestLogger.ts'

/** Create the one Prisma client the server shares. Prisma 7 talks to Postgres through the `pg` driver adapter. */
export function createPrismaClient(databaseUrl: string, logQueries: boolean): PrismaClient {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
    log: [
      { emit: 'event', level: 'query' },
      { emit: 'event', level: 'warn' },
    ],
  })
  if (logQueries) {
    prisma.$on('query', (event) => {
      log(`  prisma ${event.duration.toFixed(1)}ms ${event.query}`)
    })
  }
  prisma.$on('warn', (event) => {
    log(`  prisma:warn ${event.message}`)
  })
  return prisma
}
