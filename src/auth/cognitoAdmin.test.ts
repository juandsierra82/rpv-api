import {
  AdminCreateUserCommand,
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  CognitoIdentityProviderClient,
  CognitoIdentityProviderServiceException,
} from '@aws-sdk/client-cognito-identity-provider'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { expectGraphQLError } from '../test/helpers.ts'
import { createCognitoAdmin } from './cognitoAdmin.ts'

const cognitoError = (name: string) =>
  new CognitoIdentityProviderServiceException({
    name,
    $fault: 'client',
    $metadata: {},
    message: name,
  })

/** CognitoIdentityProviderClient.send, replaced for every test: no request reaches AWS. */
const send = vi.fn<(command: unknown) => Promise<unknown>>()
beforeEach(() => {
  send.mockReset()
  vi.spyOn(CognitoIdentityProviderClient.prototype, 'send').mockImplementation(send as never)
})

const admin = () => createCognitoAdmin({ userPoolId: 'pool-1', region: 'us-east-1' })
const sent = (call: number) => send.mock.calls[call]?.[0] as { input: Record<string, unknown> }

describe('cognito admin', () => {
  it('invite creates the user with a verified email, and Cognito emails the invitation', async () => {
    send.mockResolvedValue({})
    await admin().invite('ana@example.com')
    expect(sent(0)).toBeInstanceOf(AdminCreateUserCommand)
    expect(sent(0).input).toEqual({
      UserPoolId: 'pool-1',
      Username: 'ana@example.com',
      UserAttributes: [
        { Name: 'email', Value: 'ana@example.com' },
        { Name: 'email_verified', Value: 'true' },
      ],
      DesiredDeliveryMediums: ['EMAIL'],
      MessageAction: undefined,
    })
  })

  it('invite treats an existing Cognito user as done', async () => {
    send.mockRejectedValue(cognitoError('UsernameExistsException'))
    await expect(admin().invite('ana@example.com')).resolves.toBeUndefined()
  })

  it.each(['LimitExceededException', 'TooManyRequestsException'])(
    '%s becomes RATE_LIMITED',
    async (name) => {
      send.mockRejectedValue(cognitoError(name))
      await expectGraphQLError(
        admin().invite('ana@example.com'),
        'RATE_LIMITED',
        /daily email limit/,
      )
    },
  )

  it('other errors pass through', async () => {
    send.mockRejectedValue(cognitoError('InvalidParameterException'))
    await expect(admin().invite('ana@example.com')).rejects.toThrow('InvalidParameterException')
  })

  it('resend asks Cognito to RESEND', async () => {
    send.mockResolvedValue({})
    await admin().resend('ana@example.com')
    expect(sent(0).input).toMatchObject({ MessageAction: 'RESEND' })
  })

  it('resend creates the Cognito user when it is missing', async () => {
    send.mockRejectedValueOnce(cognitoError('UserNotFoundException')).mockResolvedValueOnce({})
    await admin().resend('ana@example.com')
    expect(send).toHaveBeenCalledTimes(2)
    expect(sent(1).input).toMatchObject({ MessageAction: undefined })
  })

  it('resend is a CONFLICT once the person has set their own password', async () => {
    send.mockRejectedValue(cognitoError('UnsupportedUserStateException'))
    await expectGraphQLError(admin().resend('ana@example.com'), 'CONFLICT', /own password/)
  })

  it.each([
    ['disable', AdminDisableUserCommand],
    ['enable', AdminEnableUserCommand],
  ] as const)(
    '%s changes every account with the email, Google ones too',
    async (action, Command) => {
      send.mockResolvedValueOnce({ Users: [{ Username: 'sub-1' }, { Username: 'google_1' }] })
      send.mockResolvedValue({})
      await admin()[action]('ana@example.com')
      expect(sent(0).input).toEqual({ UserPoolId: 'pool-1', Filter: 'email = "ana@example.com"' })
      expect(sent(1)).toBeInstanceOf(Command)
      expect(sent(1).input).toEqual({ UserPoolId: 'pool-1', Username: 'sub-1' })
      expect(sent(2)).toBeInstanceOf(Command)
      expect(sent(2).input).toEqual({ UserPoolId: 'pool-1', Username: 'google_1' })
      expect(send).toHaveBeenCalledTimes(3)
    },
  )

  it('disable is fine without an account, and quotes in the email stay inside the filter', async () => {
    send.mockResolvedValue({ Users: [] })
    await admin().disable('a"b@example.com')
    expect(sent(0).input).toMatchObject({ Filter: 'email = "a\\"b@example.com"' })
    expect(send).toHaveBeenCalledOnce()
  })
})
