import {
  CognitoIdentityProviderClient,
  GetUserCommand,
  NotAuthorizedException,
  UserNotFoundException,
} from '@aws-sdk/client-cognito-identity-provider'
import { CognitoJwtVerifier } from 'aws-jwt-verify'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { findAuthUser, readBearerToken, type AuthService } from './authService.ts'

export interface CognitoSettings {
  userPoolId: string
  clientId: string
  /** The sign-in domain, e.g. royalpalmvillas.auth.us-east-1.amazoncognito.com */
  domain: string
}

/**
 * Accepts Cognito access tokens (from Google, or email + password on the website's sign-in form).
 * Passwords never reach this API. A Cognito identity is linked to a `users` row by verified email
 * the first time it is seen (`user_identities`), so only emails in `users` get in. No `login`:
 * the frontend signs in with Cognito directly.
 */
export function createCognitoAuthService(
  prisma: PrismaClient,
  { userPoolId, clientId, domain }: CognitoSettings,
): AuthService {
  const verifier = CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: 'access' })
  const cognito = new CognitoIdentityProviderClient({ region: userPoolId.split('_')[0] })

  return {
    async authenticate(req) {
      const token = readBearerToken(req)
      if (!token) return null
      let sub: string
      let scope: string
      try {
        ;({ sub, scope } = await verifier.verify(token))
      } catch {
        return null
      }

      const identity = await prisma.userIdentity.findUnique({ where: { sub } })
      if (identity) return findAuthUser(prisma, { id: identity.userId })

      const email = scope.split(' ').includes('openid')
        ? await emailFromUserInfo(domain, token)
        : await emailFromGetUser(cognito, token)
      if (!email) return null
      const user = await findAuthUser(prisma, { email })
      if (!user) return null
      await prisma.userIdentity.upsert({
        where: { sub },
        create: { sub, userId: user.id },
        update: {},
      })
      return user
    },
  }
}

interface EmailClaims {
  email?: string
  email_verified?: string | boolean
}

function verifiedEmail({ email, email_verified }: EmailClaims): string | null {
  const verified = email_verified === true || email_verified === 'true'
  return verified && email ? email.toLowerCase() : null
}

// Access tokens don't carry the email, and which endpoint gives it depends on the token's scope:
// Google sign-ins (Cognito's pages) have `openid`; the website's password form has only
// `aws.cognito.signin.user.admin`. Each endpoint refuses the other's tokens.

async function emailFromUserInfo(domain: string, accessToken: string): Promise<string | null> {
  const response = await fetch(`https://${domain}/oauth2/userInfo`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  return response.ok ? verifiedEmail((await response.json()) as EmailClaims) : null
}

async function emailFromGetUser(
  cognito: CognitoIdentityProviderClient,
  accessToken: string,
): Promise<string | null> {
  try {
    const { UserAttributes = [] } = await cognito.send(
      new GetUserCommand({ AccessToken: accessToken }),
    )
    const value = (name: string) => UserAttributes.find(({ Name }) => Name === name)?.Value
    return verifiedEmail({ email: value('email'), email_verified: value('email_verified') })
  } catch (error) {
    if (error instanceof NotAuthorizedException || error instanceof UserNotFoundException)
      return null
    throw error
  }
}
