import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'

/**
 * Development helper: signs in on Cognito's pages and prints an access token for curl.
 *   TOKEN=$(yarn -s auth:token)            # choose Google or email + password on the page
 *   TOKEN=$(yarn -s auth:token --google)   # go straight to Google
 * The token goes to stdout only; messages go to stderr. Nothing is written to disk.
 */
const PORT = 4180
const REDIRECT_URI = `http://localhost:${String(PORT)}/callback`
const TIMEOUT_MS = 5 * 60_000

const domain = process.env.COGNITO_DOMAIN
const clientId = process.env.COGNITO_CLIENT_ID
if (!domain || !clientId) {
  console.error('Set COGNITO_DOMAIN and COGNITO_CLIENT_ID in .env (see AWS-Cognito-Management.md).')
  process.exit(1)
}

const base64url = (buffer: Buffer) => buffer.toString('base64url')
const verifier = base64url(randomBytes(32))
const challenge = base64url(createHash('sha256').update(verifier).digest())
const state = base64url(randomBytes(16))

const authorize = new URL(`https://${domain}/oauth2/authorize`)
authorize.search = new URLSearchParams({
  client_id: clientId,
  response_type: 'code',
  scope: 'openid email profile',
  redirect_uri: REDIRECT_URI,
  code_challenge: challenge,
  code_challenge_method: 'S256',
  state,
  ...(process.argv.includes('--google') ? { identity_provider: 'Google' } : {}),
}).toString()

async function exchange(code: string): Promise<string> {
  const response = await fetch(`https://${domain}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId ?? '',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    }),
  })
  const body = (await response.json()) as { access_token?: string; error?: string }
  if (!response.ok || !body.access_token) {
    throw new Error(`Token exchange failed: ${body.error ?? String(response.status)}`)
  }
  return body.access_token
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', REDIRECT_URI)
  if (url.pathname !== '/callback') {
    res.writeHead(404).end()
    return
  }
  const finish = (status: number, message: string, token?: string) => {
    res.writeHead(status, { 'Content-Type': 'text/plain' }).end(message)
    server.close()
    if (token) console.log(token)
    else {
      console.error(message)
      process.exitCode = 1
    }
  }
  const error = url.searchParams.get('error_description') ?? url.searchParams.get('error')
  const code = url.searchParams.get('code')
  if (error) {
    finish(400, `Sign-in failed: ${error}`)
    return
  }
  if (url.searchParams.get('state') !== state || !code) {
    finish(400, 'Unexpected callback.')
    return
  }
  exchange(code).then(
    (token) => {
      finish(200, 'Signed in. You can close this tab and go back to the terminal.', token)
    },
    (failure: unknown) => {
      finish(500, failure instanceof Error ? failure.message : 'Token exchange failed.')
    },
  )
})

server.listen(PORT, 'localhost', () => {
  console.error(`Open this link in your browser and sign in:\n\n${authorize.toString()}\n`)
  console.error(`Waiting for the sign-in on ${REDIRECT_URI} (5 minutes)…`)
})
setTimeout(() => {
  console.error('Timed out waiting for the sign-in.')
  process.exit(1)
}, TIMEOUT_MS).unref()
