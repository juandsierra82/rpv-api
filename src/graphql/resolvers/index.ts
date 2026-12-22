import type { Resolvers } from '../generated/resolvers-types.ts'
import { CurrentUser, SignInLink, authMutations, authQueries } from './auth.ts'
import { announcementMutations, announcementQueries } from './announcements.ts'
import { Document, documentMutations, documentQueries } from './documents.ts'
import { Person, personMutations, personQueries } from './people.ts'
import { BoardMember, boardQueries } from './board.ts'
import { Building, buildingMutations, buildingQueries } from './buildings.ts'
import { Committee, CommitteeMember, committeeMutations, committeeQueries } from './committees.ts'
import { inviteMutations } from './invites.ts'
import { roleMutations, roleQueries } from './roles.ts'
import { DateScalar, DateTimeScalar } from './scalars.ts'
import { transactionMutations, transactionQueries, UnitTransaction } from './transactions.ts'
import { Unit, UnitOwner, UnitResident, unitMutations, unitQueries } from './units.ts'
import { User, userMutations, userQueries } from './users.ts'

export const resolvers: Resolvers = {
  Date: DateScalar,
  DateTime: DateTimeScalar,
  Query: {
    ...authQueries,
    ...userQueries,
    ...personQueries,
    ...unitQueries,
    ...transactionQueries,
    ...roleQueries,
    ...boardQueries,
    ...buildingQueries,
    ...committeeQueries,
    ...announcementQueries,
    ...documentQueries,
  },
  Mutation: {
    ...authMutations,
    ...userMutations,
    ...personMutations,
    ...unitMutations,
    ...transactionMutations,
    ...roleMutations,
    ...buildingMutations,
    ...committeeMutations,
    ...inviteMutations,
    ...announcementMutations,
    ...documentMutations,
  },
  User,
  Person,
  Unit,
  UnitOwner,
  UnitResident,
  UnitTransaction,
  Document,
  Building,
  Committee,
  CommitteeMember,
  BoardMember,
  CurrentUser,
  SignInLink,
}
