import type { Resolvers } from '../generated/resolvers-types.ts'
import { announcementMutations, announcementQueries } from './announcements.ts'
import { documentMutations, documentQueries } from './documents.ts'
import { Person, personMutations, personQueries } from './people.ts'
import { DateScalar, DateTimeScalar } from './scalars.ts'
import { Unit, UnitOwner, UnitResident, unitMutations, unitQueries } from './units.ts'
import { User, userMutations, userQueries } from './users.ts'

export const resolvers: Resolvers = {
  Date: DateScalar,
  DateTime: DateTimeScalar,
  Query: {
    ...userQueries,
    ...personQueries,
    ...unitQueries,
    ...announcementQueries,
    ...documentQueries,
  },
  Mutation: {
    ...userMutations,
    ...personMutations,
    ...unitMutations,
    ...announcementMutations,
    ...documentMutations,
  },
  User,
  Person,
  Unit,
  UnitOwner,
  UnitResident,
}
