import type { Resolvers } from '../generated/resolvers-types.ts'
import { CurrentUser, SignInLink, authMutations, authQueries } from './auth.ts'
import { announcementMutations, announcementQueries } from './announcements.ts'
import { Document, documentMutations, documentQueries } from './documents.ts'
import { Person, personMutations, personQueries } from './people.ts'
import { BoardMember, boardQueries } from './board.ts'
import { Building, buildingMutations, buildingQueries } from './buildings.ts'
import { Committee, CommitteeMember, committeeMutations, committeeQueries } from './committees.ts'
import { Completion, completionMutations } from './completions.ts'
import { FundingDirective, fundingMutations, fundingQueries } from './funding.ts'
import { inviteMutations } from './invites.ts'
import { Note, noteMutations } from './notes.ts'
import { Project, projectMutations, projectQueries, Workflow, WorkflowStep } from './projects.ts'
import { roleMutations, roleQueries } from './roles.ts'
import { tagMutations, tagQueries } from './tags.ts'
import { DateScalar, DateTimeScalar } from './scalars.ts'
import {
  Transaction,
  TransactionGroup,
  transactionMutations,
  transactionQueries,
} from './transactions.ts'
import { Unit, UnitOwner, UnitResident, unitMutations, unitQueries } from './units.ts'
import {
  Vendor,
  VendorAssignment,
  VendorCredential,
  vendorMutations,
  vendorQueries,
} from './vendors.ts'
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
    ...fundingQueries,
    ...roleQueries,
    ...boardQueries,
    ...buildingQueries,
    ...committeeQueries,
    ...projectQueries,
    ...vendorQueries,
    ...tagQueries,
    ...announcementQueries,
    ...documentQueries,
  },
  Mutation: {
    ...authMutations,
    ...userMutations,
    ...personMutations,
    ...unitMutations,
    ...transactionMutations,
    ...fundingMutations,
    ...roleMutations,
    ...buildingMutations,
    ...committeeMutations,
    ...projectMutations,
    ...vendorMutations,
    ...tagMutations,
    ...noteMutations,
    ...completionMutations,
    ...inviteMutations,
    ...announcementMutations,
    ...documentMutations,
  },
  User,
  Person,
  Unit,
  UnitOwner,
  UnitResident,
  Transaction,
  TransactionGroup,
  FundingDirective,
  Document,
  Building,
  Committee,
  CommitteeMember,
  BoardMember,
  Project,
  Workflow,
  WorkflowStep,
  Vendor,
  VendorCredential,
  VendorAssignment,
  Note,
  Completion,
  CurrentUser,
  SignInLink,
}
