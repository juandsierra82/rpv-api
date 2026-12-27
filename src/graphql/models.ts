import type {
  CommitteeMember,
  Note,
  PaymentMatch,
  Person,
  Role,
  Transaction,
  TransactionGroup,
  Unit,
  User,
  Vendor,
  VendorAssignment,
} from '../generated/prisma/client.ts'
import type { StepWithParents, WorkflowGraph } from '../projects/workflowGraph.ts'

/** Active owner and resident counts, loaded together with units (see `unitCountsInclude`). */
export interface UnitCounts {
  owners: number
  residents: number
}

/** A unit as resolvers receive it: lists load it with its counts, single lookups without. */
export type UnitParent = Unit & { _count?: UnitCounts }

/** A committee seat as resolvers receive it: lists load the person and role with it. */
export type CommitteeMemberParent = CommitteeMember & { person?: Person; role?: Role }

/** A workflow step as resolvers receive it: with its whole workflow, so its fields need no queries. */
export type WorkflowStepParent = StepWithParents & { workflow: WorkflowGraph }

/** A vendor assignment as resolvers receive it: lists on projects load the vendor with it. */
export type VendorAssignmentParent = VendorAssignment & { vendor?: Vendor }

/** A transaction as resolvers receive it: with its group, which has its number, date and reference. */
export type TransactionParent = Transaction & {
  group: TransactionGroup & { reversedBy: { id: string } | null }
}

export type PaymentMatchParent = PaymentMatch & {
  payment: TransactionParent
  charge: TransactionParent
}

/** A note as resolvers receive it: always with its author. */
export type NoteParent = Note & { user: User }
