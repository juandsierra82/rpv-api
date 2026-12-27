import path from 'node:path'
import { checkProductionOnly } from './productionOnly.ts'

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

function filesStorage(): 'local' | 's3' {
  const raw = process.env.FILES_STORAGE ?? 'local'
  if (raw !== 'local' && raw !== 's3') {
    throw new Error(`FILES_STORAGE must be "local" or "s3", got "${raw}".`)
  }
  return raw
}

function authProvider(): 'mock' | 'cognito' {
  const raw = process.env.AUTH_PROVIDER ?? 'mock'
  if (raw !== 'mock' && raw !== 'cognito') {
    throw new Error(`AUTH_PROVIDER must be "mock" or "cognito", got "${raw}".`)
  }
  return raw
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
  /** Signs sign-in link sessions (at least 32 characters). */
  signInLinkSecret: required('SIGN_IN_LINK_SECRET'),
  /** "mock" (local development: login without a password) or "cognito" (real sign-in). */
  authProvider: authProvider(),
  /** Cognito settings; required when AUTH_PROVIDER=cognito. */
  cognito: {
    userPoolId: process.env.COGNITO_USER_POOL_ID,
    clientId: process.env.COGNITO_CLIENT_ID,
    domain: process.env.COGNITO_DOMAIN,
  },
  /** This API's public address; stored file paths (/files/...) are returned as full URLs on it. */
  apiUrl: (process.env.API_URL ?? `http://localhost:${String(port('PORT', 4000))}`).replace(
    /\/$/,
    '',
  ),
  /** The website's address, used to build links that open the frontend (e.g. sign-in links). */
  frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:5173',
  logDbQueries: bool('LOG_DB_QUERIES', true),
  /** Where document files are served from: "local" (FILES_DIR) or "s3" (S3_BUCKET under files/). */
  filesStorage: filesStorage(),
  filesDir: path.resolve(process.env.FILES_DIR ?? 'storage/files'),
  s3Bucket: process.env.S3_BUCKET,
  awsRegion: process.env.AWS_REGION ?? 'us-east-1',
}

export const isProduction = env.nodeEnv === 'production'

checkProductionOnly(
  { COGNITO_USER_POOL_ID: env.cognito.userPoolId, S3_BUCKET: env.s3Bucket },
  isProduction,
)
