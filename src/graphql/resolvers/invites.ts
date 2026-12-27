import type { User } from '../../generated/prisma/client.ts'
import { badUserInput, conflict } from '../errors.ts'
import type {
  AccessStatus,
  MutationResolvers,
  PersonAccess,
  PersonResolvers,
} from '../generated/resolvers-types.ts'
import { deleteAccount } from './users.ts'

/** How long an invitation's temporary password works (the user pool's UnusedAccountValidityDays). */
export const INVITE_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000

type AccountRow = User & { identities: { id: string }[] }

/** A person's sign-in access, worked out from their users row and whether they've signed in. */
export function accessOf(user: AccountRow | null, now = Date.now()): PersonAccess {
  if (!user) {
    return {
      status: 'NOT_INVITED',
      email: null,
      isAdmin: false,
      invitedAt: null,
      inviteExpiresAt: null,
    }
  }
  const signedIn = user.identities.length > 0
  const expiresAt = user.inviteSentAt
    ? new Date(user.inviteSentAt.getTime() + INVITE_DAYS * DAY_MS)
    : null
  let status: AccessStatus = 'INVITED'
  if (signedIn) status = 'ACTIVE'
  else if (expiresAt && expiresAt.getTime() < now) status = 'EXPIRED'
  return {
    status,
    email: user.email,
    isAdmin: user.isAdmin,
    invitedAt: user.inviteSentAt,
    inviteExpiresAt: signedIn ? null : expiresAt,
  }
}

const withAccount = {
  user: { include: { identities: { select: { id: true }, take: 1 } } },
} as const

export const accessFields: Pick<PersonResolvers, 'access'> = {
  // Admin accounts only. One batched query per list: Prisma combines the findUnique lookups.
  access: async (person, _args, { prisma, currentUser }) => {
    if (!currentUser?.isAdmin) return null
    const user = await prisma.person.findUnique({ where: { id: person.id } }).user(withAccount.user)
    return accessOf(user)
  },
}

export const inviteMutations: MutationResolvers = {
  invitePerson: async (_parent, { personId, isAdmin }, { prisma, cognitoAdmin }) => {
    const person = await prisma.person.findUnique({ where: { id: personId }, include: withAccount })
    if (!person) throw badUserInput('There is no person with this id.')
    if (person.archivedAt) throw badUserInput('This person is archived. Unarchive them first.')
    const email = person.email?.trim().toLowerCase()
    if (!email) throw badUserInput('This person has no email. Add one to invite them.')
    if (person.user)
      throw conflict('This person already has an account. Resend the invite instead.')
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
      throw conflict('Another account already uses this email.')
    }
    // The account and Cognito's invitation succeed or fail together.
    await prisma.$transaction(async (tx) => {
      await tx.user.create({
        data: {
          email,
          name: person.name,
          personId,
          isAdmin,
          inviteSentAt: new Date(),
        },
      })
      await cognitoAdmin?.invite(email)
    })
    return person
  },
  resendInvite: async (_parent, { personId }, { prisma, cognitoAdmin }) => {
    const person = await prisma.person.findUnique({ where: { id: personId }, include: withAccount })
    if (!person) throw badUserInput('There is no person with this id.')
    if (!person.user) throw conflict('This person has no account yet. Invite them first.')
    if (person.user.identities.length > 0) {
      throw conflict('This person has already signed in. They can use "Forgot password" if needed.')
    }
    await cognitoAdmin?.resend(person.user.email)
    await prisma.user.update({ where: { id: person.user.id }, data: { inviteSentAt: new Date() } })
    return person
  },
  removeAccess: async (_parent, { personId }, { prisma, cognitoAdmin, currentUser }) => {
    const person = await prisma.person.findUnique({ where: { id: personId }, include: withAccount })
    if (!person) throw badUserInput('There is no person with this id.')
    const user = person.user
    if (!user) throw conflict('This person has no account.')
    if (user.id === currentUser?.id) throw conflict("You can't remove your own access.")
    await prisma.$transaction(async (tx) => {
      // Identities go with it (cascade); sign-in links it created keep existing without a creator.
      await deleteAccount(tx, user.id)
      await cognitoAdmin?.remove(user.email)
    })
    return person
  },
}
