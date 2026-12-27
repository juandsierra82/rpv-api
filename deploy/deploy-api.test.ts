import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/** Every one of these must pass before a deploy touches the server. Don't remove any. */
const CHECKS = [
  'yarn -s typecheck',
  'yarn -s lint',
  'yarn -s format:check',
  // A leftover `.only` would skip the other tests, so it must count as a failure.
  'yarn -s test --allowOnly=false',
  'yarn -s test:db --allowOnly=false',
]

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'rpv-deploy-test-'))
  const standIn = (name: string, body: string) => {
    const file = path.join(dir, name)
    writeFileSync(file, `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\n${body}\n`)
    chmodSync(file, 0o755)
  }
  standIn('yarn', '[[ "yarn $*" != "$FAILING" ]]')
  standIn(
    'git',
    `case "$1" in
      rev-parse) echo abc123 ;;
      status) [[ "$GIT_STATUS" != broken ]] || exit 128; printf '%s' "$GIT_STATUS" ;;
    esac`,
  )
  standIn('ssh', 'cat > /dev/null')
  standIn('curl', 'echo ok')
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** Runs the real script with stand-ins for the commands that reach outside; returns what it called. */
function deploy({ failing = '', gitStatus = '' } = {}) {
  const calls = path.join(dir, 'calls')
  const { status, stderr } = spawnSync('bash', ['deploy/deploy-api.sh', '--yes'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: `${dir}:${process.env.PATH ?? ''}`,
      CALLS: calls,
      FAILING: failing,
      GIT_STATUS: gitStatus,
      // Nowhere, in case a stand-in is ever skipped.
      RPV_SSH_HOST: 'server.invalid',
      RPV_SITE_URL: 'https://site.invalid',
    },
  })
  return {
    status,
    stderr: stderr.toString(),
    calls: readFileSync(calls, 'utf8').trim().split('\n'),
  }
}
const reachesServer = (call: string) => /^(ssh|curl|git archive)/.test(call)

describe('deploy-api.sh', () => {
  it('runs every check before it touches the server', () => {
    const { status, calls } = deploy()
    expect(status).toBe(0)
    const firstRemote = calls.findIndex(reachesServer)
    expect(firstRemote).toBeGreaterThan(0)
    expect(calls.slice(0, firstRemote)).toEqual(expect.arrayContaining(CHECKS))
    expect(calls.some((call) => call.includes('docker build'))).toBe(true)
  })

  it.each(CHECKS)('stops when "%s" fails', (check) => {
    const { status, calls } = deploy({ failing: check })
    expect(calls).toContain(check)
    expect(status).not.toBe(0)
    expect(calls.filter(reachesServer)).toEqual([])
  })

  it.each([
    ['a changed file', ' M src/app.ts'],
    ['a new file', '?? src/new.ts'],
  ])('refuses to run with %s that is not committed', (_case, gitStatus) => {
    const { status, stderr, calls } = deploy({ gitStatus })
    expect(status).toBe(1)
    expect(stderr).toContain('uncommitted changes')
    expect(calls).toEqual(['git status --porcelain'])
  })

  it('refuses to run when git cannot tell', () => {
    const { status, calls } = deploy({ gitStatus: 'broken' })
    expect(status).not.toBe(0)
    expect(calls).toEqual(['git status --porcelain'])
  })

  it('the test commands run the real tests', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>
    }
    expect(scripts).toMatchObject({
      test: 'vitest run',
      'test:db': 'vitest run --config vitest.db.config.ts',
    })
  })
})
