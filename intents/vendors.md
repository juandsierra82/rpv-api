# Vendors: database and API

**Status (2026-12-26): built and checked locally, not in production.** It ships in the same single migration as projects, funding and the ledger: [`projects.md`](projects.md).
- The API agent (rpv-api) builds the database, API and docs. The frontend agent (rpv-frontend) builds the website from "API contract" and "For the frontend" below.
- The contract is the agreement between them: change it here first if either side needs something different.
- Projects, workflows, steps, funding and money: `rpv-api/intents/projects.md`.

## Context
Vendors are a directory the building can go back to, linked to the work they did.

## Decided by the user
- Vendors are kept on their own, as a directory and an archive. Name required, plus standard contact information.
- Many-to-many with projects, workflows and steps. A project can have several vendors, and a vendor can be replaced.
- Vendors have a list of credentials/qualifications, and insurance, all in **one table** (not jsonb).
- A regular vendor without a one-off project (janitor, landscaper) is assigned to an **ongoing project**: one without a projected end date.
- No visibility rules for now: any signed-in user (guests included) can read everything, `notes` too; admins change.

## Model
Every table also has a UUID `id`, `created_at`, `updated_at`.

- **Vendor (`vendors`)**: `name`, `contact_name?`, `email?`, `phone?`, `website?`, `street?`, `city?`, `state?`, `zip?`, `notes?`, `archived_at?`, and the stored totals `charged_cents` and `paid_cents` (what they billed and were paid, from the ledger)
- **VendorAssignment (`vendor_assignments`)**: `vendor_id` (Restrict), `project_id` (Cascade), `workflow_id?`, `step_id?`, `role`, `start_date?`, `end_date?`
  - Workflow and step empty = the whole project; workflow filled = that workflow; both filled = that step.
  - Foreign keys (`project_id`, `workflow_id`) → `workflows` (`project_id`, `id`) and (`workflow_id`, `step_id`) → `workflow_steps` (`workflow_id`, `id`), Cascade. Check: a step needs its workflow.
- **VendorCredential (`vendor_credentials`)**: `vendor_id` (Cascade), `type` (LICENSE, CERTIFICATION, INSURANCE, OTHER), `name`, `issuer?`, `number?`, `issued_date?`, `expires_date?`, `coverage_cents?` (insurance; bigint, since coverage can pass the 21 million dollars an int holds), `notes?`

## Rules
**Database** (by hand in the migration where Prisma can't): the foreign keys and step check above, end/expiry dates not before start/issue dates, `coverage_cents >= 0`, indexes on `vendors.name`, `vendors.archived_at`, `vendor_credentials.expires_date` and each assignment link.

**API**
- `name` and `role` can't be empty. Vendor names may repeat (two companies can share one).
- An archived vendor can't get new assignments (BAD_USER_INPUT); its past ones stay visible.
- `deleteVendor`: CONFLICT while it has assignments or transactions; archive it instead.
- The same vendor can't be assigned to the same place twice for overlapping dates (CONFLICT; checked with the project row locked).
- Replacing a vendor: set `endDate` on the old assignment and add a new one.
- Deleting a project, workflow or step (for mistakes) also deletes its assignments; archive a workflow to keep the history.

## API contract
```graphql
enum VendorStatus { ACTIVE ARCHIVED ALL }   # ACTIVE is the default
enum VendorCredentialType { LICENSE CERTIFICATION INSURANCE OTHER }

type Vendor {
  id: ID!
  name: String!
  contactName: String
  email: String
  phone: String
  website: String
  street: String
  city: String
  state: String
  zip: String
  notes: String
  "Null while active."
  archivedAt: DateTime
  "Soonest expiry first; ones without an expiry date last."
  credentials(type: VendorCredentialType): [VendorCredential!]!
  "The vendor's work, newest first. current: true leaves out ended assignments."
  assignments(current: Boolean = false): [VendorAssignment!]!
  "Billed, paid and still owed. transactions(year) and the ledger types: projects.md."
  chargedCents: Int!
  paidCents: Int!
  balanceCents: Int!
}

"A license, certification or insurance policy."
type VendorCredential {
  id: ID!
  type: VendorCredentialType!
  "E.g. \"General liability\"."
  name: String!
  issuer: String
  "License or policy number."
  number: String
  issuedDate: Date
  expiresDate: Date
  "True once expiresDate has passed; false without one."
  isExpired: Boolean!
  "Insurance only, in cents. A decimal string, because it can be too large for Int."
  coverageCents: String
  notes: String
}

"A vendor working on a project, one of its workflows, or one step."
type VendorAssignment {
  id: ID!
  vendor: Vendor!
  "What they do there, e.g. \"Roofing contractor\"."
  role: String!
  startDate: Date
  endDate: Date
  "True until endDate has passed, including before startDate."
  isCurrent: Boolean!
  project: Project!
  "Null when assigned to the whole project."
  workflow: Workflow
  "Null unless assigned to one step."
  step: WorkflowStep
}

extend type Project {
  "Every level: the project, its workflows and their steps."
  vendorAssignments(current: Boolean = true): [VendorAssignment!]!
}
extend type Workflow {
  "The workflow and its steps."
  vendorAssignments(current: Boolean = true): [VendorAssignment!]!
}
extend type WorkflowStep {
  "This step only."
  vendorAssignments(current: Boolean = true): [VendorAssignment!]!
}

type Query {
  "By name."
  vendors(filterByStatus: VendorStatus = ACTIVE): [Vendor!]!
  "Archived ones too; null when there is none."
  vendor(id: ID!): Vendor
}

# In every Update input, omitted fields stay unchanged and null clears an optional field.
input CreateVendorInput {
  name: String!
  contactName: String
  email: String
  phone: String
  website: String
  street: String
  city: String
  state: String
  zip: String
  notes: String
}
# UpdateVendorInput: the same fields, all optional.

input AddVendorCredentialInput {
  vendorId: ID!
  type: VendorCredentialType!
  name: String!
  issuer: String
  number: String
  issuedDate: Date
  expiresDate: Date
  coverageCents: String
  notes: String
}
# UpdateVendorCredentialInput: the same without vendorId, all optional.

input AssignVendorInput {
  vendorId: ID!
  "Exactly one of these three. The API fills in the levels above."
  projectId: ID
  workflowId: ID
  stepId: ID
  role: String!
  startDate: Date
  endDate: Date
}
input UpdateVendorAssignmentInput {
  role: String
  startDate: Date
  endDate: Date
}

type Mutation {
  createVendor(input: CreateVendorInput!): Vendor!
  updateVendor(id: ID!, input: UpdateVendorInput!): Vendor!
  "archivedAt defaults to now and can't be in the future; archiving again keeps the first date."
  archiveVendor(id: ID!, archivedAt: DateTime): Vendor!
  unarchiveVendor(id: ID!): Vendor!
  "For mistakes. CONFLICT while it has assignments or transactions."
  deleteVendor(id: ID!): Vendor!

  addVendorCredential(input: AddVendorCredentialInput!): VendorCredential!
  updateVendorCredential(id: ID!, input: UpdateVendorCredentialInput!): VendorCredential!
  removeVendorCredential(id: ID!): VendorCredential!

  assignVendor(input: AssignVendorInput!): VendorAssignment!
  updateVendorAssignment(id: ID!, input: UpdateVendorAssignmentInput!): VendorAssignment!
  "For mistakes. To end the work and keep the history, set endDate."
  removeVendorAssignment(id: ID!): VendorAssignment!
}
```

**Errors:** UNAUTHENTICATED (not signed in), FORBIDDEN (a change by a non-admin), NOT_FOUND (the id to change doesn't exist), BAD_USER_INPUT (empty name or role, an end or expiry date before the start or issue date, not exactly one place, an unknown vendor or place, an archived vendor, a coverage that isn't a whole number of 0 or more), CONFLICT (deleting a vendor with assignments or transactions; the same vendor in the same place for overlapping dates).

## For the frontend
**From the mock to the API** (`src/types/index.ts`, `src/mock-data/projects.ts`):

| Mock | API |
|---|---|
| `Project.id` (the slug) | `Project.slug`; `id` is now a UUID |
| `Project.startDate`, `Project.endDate` | `projectedStartDate`, `projectedEndDate`, `actualStartDate`, `actualEndDate` (all can be null; no projected end = ongoing) |
| `Project.steps` | `Project.workflows { steps }`: steps can branch and merge |
| `ProjectStep.title` | `WorkflowStep.name` |
| `ProjectStep.status` | `WorkflowStep.isDone` |
| `ProjectStep.targetDate` | `WorkflowStep.projectedEndDate` |
| `Vendor.name`, `email`, `phone` | `VendorAssignment.vendor { name email phone }`; email can now be null |
| `Vendor.role` | `VendorAssignment.role` |
| `Project.totalCost` | `Project.chargedCents`; also `paidCents` and `balanceCents` |
| `isOngoing(project)` | `Project.isOngoing` |
| `Project.bills` | `Project.transactions(kind: CHARGE)`: `ProjectBill.vendorName` is `vendor { name }`, `amount` is `amountCents`, `paid` is `paidCents`; also `balanceCents` (still owed) and `description` (what it's for) |
| `Project.documents` | `Project.documents`; vendors have them too |
| – | `Project.status`: PENDING, ACTIVE, COMPLETED, CLOSED, CANCELLED |

**A vendor can appear several times on a project,** e.g. on two steps. Group by `vendor.id` to show one card per vendor.

**Example, the project page:**
```graphql
query ($slug: String!) {
  project(slug: $slug) {
    id name summary projectedStartDate projectedEndDate actualStartDate actualEndDate percentComplete
    chargedCents paidCents balanceCents fundingDirectives { id name }
    workflows {
      id name isCompleted percentComplete
      steps { id name description isDone isReady projectedEndDate actualEndDate parents { isRequired step { id } } }
    }
    vendorAssignments { id role workflow { id name } step { id name } vendor { id name email phone } }
  }
}
```

**To decide with the frontend agent:**
- Where the vendor directory lives, and whether residents see it or only admins do. The API lets any signed-in user read it, notes included.
- How the progress graphic shows several workflows, and steps that branch.
- Which admin screens come first.
- Anything missing from the contract above.

## Avoiding N+1 queries
- A per-request loader, `src/graphql/assignmentsByProject.ts`, modelled on `src/graphql/documentsByResource.ts`: collects project ids and loads all their assignments with vendors together. Workflow and step lists are filtered from that in memory.
- `Vendor.credentials` and `Vendor.assignments` use Prisma's batched relation lookups; an assignment's project and workflow use batched `findUnique`, and its step comes from the loaded workflow.
- Measured as before, with 1 and with 10+ vendors and projects; anything that grows is reported.

## Steps (all done)
1. `prisma/schema.prisma` and the one migration shared with projects, applied to the local database with `yarn db:deploy` (`rpv_shadow` doesn't exist here).
2. `src/graphql/schema.graphql`, `codegen.ts` mappers, `context.ts` and where the context is built (the loader), then `yarn generate`.
3. `src/graphql/resolvers/vendors.ts`, registered in `resolvers/index.ts`; the new fields in `resolvers/projects.ts`. Reuse `notNull`, `conflict`, `badUserInput`, `notFound` (`errors.ts`), `today` (`resolvers/committees.ts`), and the name and date checks in `resolvers/projects.ts`.
4. Docs: this file, `DATA_MODEL.md`, and `README.md`.

**Not included:** visibility rules, seed data, the website, production, tests, a commit.

## Verification
- Database, rolled back afterwards: a step without its workflow, a workflow of another project, bad dates and deleting an assigned vendor are all rejected.
- API against a temporary local server with mock sign-in: every query, mutation and rule above, replacing a vendor, FORBIDDEN for guests. Scratch rows are deleted afterwards and row counts compared.
- Query counts as above; the earlier projects checks run again.
- `yarn typecheck`, `yarn lint`, `yarn format:check`.
