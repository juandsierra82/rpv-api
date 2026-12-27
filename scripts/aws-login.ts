// Signs in to AWS when the session has expired (runs before the server in `yarn dev`).
// Never fails: without AWS the API still starts, only stored files, uploads and invites don't work.
import { spawnSync } from 'node:child_process'

const profile = process.env.AWS_PROFILE
const usesAws = process.env.FILES_STORAGE === 's3' || process.env.AUTH_PROVIDER === 'cognito'

function hasSession(profile: string): boolean {
  const result = spawnSync('aws', ['sts', 'get-caller-identity', '--profile', profile], {
    stdio: 'ignore',
    timeout: 15_000,
  })
  return result.status === 0
}

function signIn(profile: string): boolean {
  // Without a terminal (e.g. started in the background) nobody would see the sign-in prompt.
  if (!process.stdin.isTTY) return false
  console.log(`No valid AWS session. Signing in with profile "${profile}"…`)
  return spawnSync('aws', ['sso', 'login', '--profile', profile], { stdio: 'inherit' }).status === 0
}

if (usesAws && profile && !hasSession(profile) && !signIn(profile)) {
  console.warn(
    `Not signed in to AWS: stored files, uploads and invites won't work. Run: aws sso login --profile ${profile}`,
  )
}
