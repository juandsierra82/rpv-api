import {
  AdminCreateUserCommand,
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  CognitoIdentityProviderClient,
  CognitoIdentityProviderServiceException,
  ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider'
import { conflict, rateLimited } from '../graphql/errors.ts'

/**
 * Creates Cognito sign-in accounts for invites, and turns them off and on. Cognito sends the invitation email
 * (temporary password, valid for the pool's UnusedAccountValidityDays: 7) with the pool's own text.
 * Credentials come from the AWS SDK's default chain: AWS_PROFILE locally, the bucket user's
 * keys on the server (its policy allows only the actions used here, on this pool only).
 */
export interface CognitoAdmin {
  /** Creates the account and sends the invitation. An existing account is left as is. */
  invite: (email: string) => Promise<void>
  /** Sends a new temporary password. CONFLICT once the person has set their own password. */
  resend: (email: string) => Promise<void>
  /** Turns off every sign-in account with this email; none is fine. */
  disable: (email: string) => Promise<void>
  /** Undoes `disable`. */
  enable: (email: string) => Promise<void>
}

const nameOf = (error: unknown) =>
  error instanceof CognitoIdentityProviderServiceException ? error.name : undefined

/** Cognito's own limits, e.g. its 50 emails a day, as RATE_LIMITED; anything else is rethrown. */
function translate(error: unknown): never {
  const name = nameOf(error)
  if (name === 'LimitExceededException' || name === 'TooManyRequestsException') {
    throw rateLimited("Cognito's daily email limit is reached. Try again tomorrow.")
  }
  throw error
}

export function createCognitoAdmin({
  userPoolId,
  region,
}: {
  userPoolId: string
  region: string
}): CognitoAdmin {
  const cognito = new CognitoIdentityProviderClient({ region })
  const create = (email: string, resend: boolean) =>
    cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: email,
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'email_verified', Value: 'true' },
        ],
        DesiredDeliveryMediums: ['EMAIL'],
        MessageAction: resend ? 'RESEND' : undefined,
      }),
    )
  // Google accounts have their own username (google_123…), so accounts are found by email.
  const usernames = async (email: string) => {
    const Filter = `email = "${email.replace(/["\\]/g, '\\$&')}"`
    const { Users = [] } = await cognito.send(
      new ListUsersCommand({ UserPoolId: userPoolId, Filter }),
    )
    return Users.flatMap(({ Username }) => (Username ? [Username] : []))
  }

  return {
    async invite(email) {
      try {
        await create(email, false)
      } catch (error) {
        // Already in Cognito (e.g. added by hand before): nothing to send, they can sign in.
        if (nameOf(error) === 'UsernameExistsException') return
        translate(error)
      }
    },
    async resend(email) {
      try {
        await create(email, true)
      } catch (error) {
        const name = nameOf(error)
        if (name === 'UserNotFoundException') {
          await create(email, false).catch(translate)
          return
        }
        if (name === 'UnsupportedUserStateException') {
          throw conflict('This person has already set their own password. They can sign in.')
        }
        translate(error)
      }
    },
    async disable(email) {
      for (const Username of await usernames(email)) {
        await cognito.send(new AdminDisableUserCommand({ UserPoolId: userPoolId, Username }))
      }
    },
    async enable(email) {
      for (const Username of await usernames(email)) {
        await cognito.send(new AdminEnableUserCommand({ UserPoolId: userPoolId, Username }))
      }
    },
  }
}
