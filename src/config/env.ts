import path from 'node:path'

/**
 * Reads and checks environment variables once at startup.
 * Local values come from .env (loaded by `node --env-file-if-exists=.env`).
 */

function required(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(
      `Missing environment variable ${name}. Copy .env.example to .env and fill it in.`,
    )
  }
  return value
}

function port(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Environment variable ${name} must be a port number, got "${raw}".`)
  }
  return value
}

function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer, got "${raw}".`)
  }
  return value
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]
  if (!raw) return fallback
  if (raw !== 'true' && raw !== 'false') {
    throw new Error(`Environment variable ${name} must be "true" or "false", got "${raw}".`)
  }
  return raw === 'true'
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: port('PORT', 4000),
  databaseUrl: required('DATABASE_URL'),
  /** Comma-separated list of origins allowed to call the API from a browser. */
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  mockAuthSecret: process.env.MOCK_AUTH_SECRET,
  mockTokenTtlSeconds: positiveInt('MOCK_TOKEN_TTL_SECONDS', 3600),
  logDbQueries: bool('LOG_DB_QUERIES', true),
  filesDir: path.resolve(process.env.FILES_DIR ?? 'storage/files'),
}

export const isProduction = env.nodeEnv === 'production'
