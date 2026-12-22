import type { CommitteeMember, Person, Role, Unit } from '../generated/prisma/client.ts'

/** Active owner and resident counts, loaded together with units (see `unitCountsInclude`). */
export interface UnitCounts {
  owners: number
  residents: number
}

/** A unit as resolvers receive it: lists load it with its counts, single lookups without. */
export type UnitParent = Unit & { _count?: UnitCounts }

/** A committee seat as resolvers receive it: lists load the person and role with it. */
export type CommitteeMemberParent = CommitteeMember & { person?: Person; role?: Role }
