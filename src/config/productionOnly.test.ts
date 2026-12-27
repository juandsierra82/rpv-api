import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRODUCTION } from './productionOnly.ts'

const readSettings = (file: string) => parseEnv(readFileSync(file, 'utf8'))

/** Loads the real startup settings, as the server does before anything else. */
function start(nodeEnv: string | undefined, settings: Record<string, string>) {
  vi.resetModules()
  vi.stubEnv('NODE_ENV', nodeEnv)
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value)
  return import('./env.ts')
}

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', 'postgresql://unused')
  vi.stubEnv('SIGN_IN_LINK_SECRET', 'x'.repeat(32))
  vi.stubEnv('COGNITO_USER_POOL_ID', undefined)
  vi.stubEnv('S3_BUCKET', undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe.each([
  {
    name: 'COGNITO_USER_POOL_ID' as const,
    dev: 'us-east-1_DevPool01',
    switches: [{ AUTH_PROVIDER: 'mock' }, { AUTH_PROVIDER: 'cognito' }],
  },
  {
    name: 'S3_BUCKET' as const,
    dev: 'royalpalmvillas-org-dev',
    switches: [{ FILES_STORAGE: 'local' }, { FILES_STORAGE: 's3' }],
  },
])("production's $name", ({ name, dev, switches }) => {
  const production = { [name]: PRODUCTION[name] }

  it.each([undefined, 'development', 'test', 'Production'])(
    'is refused at startup with NODE_ENV=%s',
    async (nodeEnv) => {
      await expect(start(nodeEnv, production)).rejects.toThrow(`${name} is production's`)
    },
  )

  it.each<Record<string, string>>(switches)('is refused with %o', async (setting) => {
    await expect(start('development', { ...production, ...setting })).rejects.toThrow(
      `${name} is production's`,
    )
  })

  it('is the only one production accepts', async () => {
    await expect(start('production', { [name]: dev })).rejects.toThrow(
      `${name} is not production's`,
    )
    expect((await start('production', production)).isProduction).toBe(true)
  })

  it('leaves the dev one for local work', async () => {
    expect((await start('development', { [name]: dev })).isProduction).toBe(false)
  })

  it('is the one in the production settings, and not in the local example', () => {
    expect(readSettings('deploy/production.env.example')).toMatchObject({
      NODE_ENV: 'production',
      ...production,
    })
    const example = readFileSync('.env.example', 'utf8').split('\n')
    expect(example.filter((line) => line.endsWith(`${name}=${PRODUCTION[name]}`))).toEqual([])
  })
})
