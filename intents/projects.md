# Projects, funding and the ledger

**Status (2026-12-26): built and checked locally, with [vendors](vendors.md). Nothing in production.** The website still uses its mock data, and nothing is seeded. The exact contract is `src/graphql/schema.graphql`.

**One migration** covers projects, vendors, funding, the ledger and tags: `prisma/migrations/20261227040000_projects_vendors_ledger`. It's the second file after `0_init`, which is live and isn't edited (see "Live dates" in [`deployment-plan.md`](deployment-plan.md)).

## Context
The building manages itself and needs to track its projects: the work, who does it, what pays for it, and what is owed and paid. An accountant or accounting software keeps the official books, so transactions must be easy to group and share with them.

## Decided by the user
**Work**
- A project has workflows, and a workflow has steps.
- **Workflows** form one line in a project: each has at most one before it and one after it. A boolean says whether the one before is required.
- **Steps** can have several parents, so branches can split and merge. Each link is required or not, and **required parents block**. One starting step per workflow. The database prevents circles.
- **Names** are required: a workflow's is unique in its project, a step's in its workflow. Descriptions and dates are optional.
- **Dates** come in two kinds, projected and actual, on projects, workflows and steps. An ongoing project (janitor, landscaping) has no projected end date.
- An admin marks a workflow completed, once all its steps are done. Workflows can be archived.
- **Status** of a project: PENDING, ACTIVE (default), COMPLETED, CLOSED, CANCELLED. The website and admins decide when to set it; neither the database nor the API changes it on its own.
- **Documents** can belong to projects, vendors, transaction groups and single transactions (contracts, certificates, invoices, receipts). A transaction with documents can't be removed.
- **Repeats:** projects, workflows and steps can repeat. The website sends and gets one `schedule`: `startDate`, `frequency` (`DAILY` to `YEARLY`), `on` (`SAME_DATE`, `SAME_WEEKDAY` like the first Thursday, `LAST_WEEKDAY`) and, when reading, a `label`. Only the rule is stored; `nextDueDate` is worked out.
  - Each time it's done is recorded in `completions`: the due date, the date it was really done, and who marked it (`addCompletion`, `removeCompletion`).
  - Due dates are fixed: late work doesn't move them. The website moves them by changing the schedule; done dates stay.
  - Due dates stop at the projected end date, and there are none once it has an actual end date.
  - A repeating step is finished only when an admin ends it for good (`actualEndDate`), so its workflow stays open until then.
  - Not included: several days in one schedule ("Tuesdays and Fridays": use two steps), and skipping one due date without marking it done.

**Money**
- `funding_directives` (special assessments, budgets, ...) have a name, an amount and a description; many-to-many with projects.
- One ledger for units and projects: charges and payments work the same for both. It's polymorphic: `transactee_type` and `transactee_id`, always required. A project's line items are its charges.
- Single-entry: one row per charge or payment, tagged with its vendor and directive, so the same money can be seen by unit, project, vendor or directive without repeating it.
- Every transaction belongs to a numbered group. A group sent to the accountant is locked; a mistake is corrected with a reversing group.
- Totals are stored and kept up to date by database triggers.
- **Notes:** a project has many notes, in their own table, `notes`: `notable_type` + `notable_id` (projects only for now), `user_id` (the author, required), `body`, timestamps. The API sets the author to the caller. Any admin can edit or delete a note.
- `Project.notes` is newest first, and only admins can read it; it's empty for everyone else. Deleting a project deletes its notes. An account that wrote notes can't be deleted.
- `category` of a transaction stays optional and can be left blank for now. Projects have no category; they have [tags](tags.md).

## Model
Every table also has a UUID `id`, `created_at` and `updated_at`. Business dates have no time.

- **`projects`**: `building_id` (Restrict), `slug` (unique), `name`, `summary`, `status`, the four dates, `charged_cents`, `paid_cents`
- **`workflows`**: `project_id` (Cascade), `parent_id?`, `parent_required`, `name`, `description?`, the four dates, `archived_at?`
- **`workflow_steps`**: `workflow_id` (Cascade), `name`, `description?`, the four dates, `sort_order`
- **`step_parents`**: `workflow_id`, `step_id`, `parent_id`, `is_required`
- **The four dates**: `projected_start_date?`, `projected_end_date?`, `actual_start_date?`, `actual_end_date?`. On a step or workflow, `actual_end_date` set = done.
- **`funding_directives`**: `name`, `amount_cents` (> 0), `description?`, and the totals `unit_charged_cents`, `unit_paid_cents`, `project_charged_cents`, `project_paid_cents`
- **`project_funding`**: `project_id`, `funding_directive_id`; unique pair
- **`transaction_groups`**: `number` (unique, assigned by the database; gaps are possible), `date`, `year` (generated from `date`), `description`, `reference?` (e.g. a check number), `created_by_id?` (user), `sent_to_accountant_at?`, `reverses_group_id?` (unique)
- **`transactions`** (today's `unit_transactions`, renamed): `group_id`, `transactee_type` (UNIT, PROJECT), `transactee_id`, `kind` (CHARGE, PAYMENT), `sort_order`, `category?`, `amount_cents`, `vendor_id?`, `funding_directive_id?`, `due_date?`, `description?`, `notes?`, `person_id?`, `paid_by?`, `method?`. `date`, `year` and `reference` move to the group.
- **`units`** and **`vendors`** also get `charged_cents`, `paid_cents`

**Example,** one check covering two of the roof's charges, paid from two directives:

| Group | Transactee | Kind | Applies to | Vendor | Directive | Amount |
|---|---|---|---|---|---|---|
| 1042, check 1001 | Roof project | PAYMENT | Tear-off | Random Roofing | Roof assessment | $40,000 |
| 1042, check 1001 | Roof project | PAYMENT | Membrane | Random Roofing | Reserves | $20,000 |

## Rules
**Database**
- No circles, one line of workflows, one starting step, end dates not before start dates (projected and actual each).
- A transaction's unit or project exists, and can't be deleted while it has transactions; nor can its vendor or directive.
- A charge needs a description (what it's for); a payment doesn't.
- **`payment_matches`:** `payment_id`, `charge_id`, `amount_cents`. A payment covers one or more charges of the same unit or project, never for more than either amount. It can change after the groups are sent; the rest of a payment is credit. Reversing either side removes the match. A charge with payments can't be deleted.
- Unit transactions have no vendor.
- `amount_cents` is positive, except in a reversing group, where it's negative. A reversal then lowers the original total instead of counting as a payment.
- Once a group is sent, it and its transactions can't be changed or deleted, and the mark can't be removed. Links to a deleted person or user are still cleared.
- Stored totals change with every transaction added, changed or deleted.

**API**
- **CONFLICT:** a step done while a required parent is pending (also when reopening the parent); a workflow completed with pending steps or before its required parent; a repeated name or slug; changing a sent group; reversing a group twice, or reversing a reversal; removing a directive from a project that has transactions using it.
- **BAD_USER_INPUT:** a circle, a second starting step, a parent from another workflow or project, dates out of order, an empty description, a group without transactions, an amount that isn't above 0, a directive that isn't linked to the project.
- A payment takes the vendor and directive of the charge it applies to unless given.
- A group and its transactions are saved together or not at all.

**Archiving a workflow:** hidden from `Project.workflows` (unless `filterByStatus` is ARCHIVED or ALL) and from the project's percent. It keeps its place in the line, but doesn't hold back the next workflow.

**Deleting (permanent):**
- a project deletes its workflows, steps and vendor assignments; refused while it has transactions
- a workflow deletes its steps; the next workflow follows the previous one
- a step: the steps after it follow the ones before it (required only if both links were); CONFLICT if that leaves several starting steps

**Who sees what**
- Unit transactions and balances: admins, guests, and that unit's own people, as today.
- Project transactions, directives, and the totals of projects, vendors and directives: any signed-in user.
- Groups (their lists, totals, transactions and who created them): admins and guests, because one group can hold many units' charges.
- Changes: admins only.

## API contract
The parts below are a summary; `src/graphql/schema.graphql` has every field and input. For projects, workflows and steps, `projectedStartDate`, `projectedEndDate`, `actualStartDate` and `actualEndDate` replace `startDate`, `endDate`, `targetEndDate` and `completedDate`, in the types and inputs. Setting `actualEndDate` marks a step or workflow done; null reopens it.

```graphql
enum TransacteeType { UNIT PROJECT }

type FundingDirective {
  id: ID!
  name: String!
  amountCents: Int!
  description: String
  projects: [Project!]!
  "Charged to units."
  unitChargedCents: Int!
  "Collected from units."
  unitPaidCents: Int!
  "Billed to projects."
  projectChargedCents: Int!
  "Spent on projects."
  projectPaidCents: Int!
  "Newest first. Unit transactions only for those who can see that unit's ledger."
  transactions: [Transaction!]!
}

type Transaction {
  id: ID!
  transacteeType: TransacteeType!
  "Set when transacteeType is UNIT."
  unit: Unit
  "Set when transacteeType is PROJECT."
  project: Project
  "The group's number, date, year and reference."
  number: Int!
  date: Date!
  year: Int!
  reference: String
  kind: TransactionKind!
  category: TransactionCategory
  "Negative only in a reversing group."
  amountCents: Int!
  "As it counts toward the balance: charges +, payments -."
  signedAmountCents: Int!
  "Charges only: paid on it so far, and still owed. Null on payments and reversals."
  paidCents: Int
  balanceCents: Int
  vendor: Vendor
  fundingDirective: FundingDirective
  dueDate: Date
  description: String
  notes: String
  person: Person
  paidBy: String
  method: PaymentMethod
  matches: [PaymentMatch!]!
  unmatchedCents: Int
  "Null unless the caller sees everything."
  group: TransactionGroup
}

"Transactions that happened together, e.g. one check. Admins and guests only."
type TransactionGroup {
  id: ID!
  number: Int!
  date: Date!
  year: Int!
  description: String!
  reference: String
  "Charges and payments added up separately."
  chargedCents: Int!
  paidCents: Int!
  transactions: [Transaction!]!
  createdBy: User
  "Null until sent. A sent group is locked."
  sentToAccountantAt: DateTime
  reverses: TransactionGroup
  reversedBy: TransactionGroup
  createdAt: DateTime!
  updatedAt: DateTime!
}

extend type Project {
  fundingDirectives: [FundingDirective!]!
  chargedCents: Int!
  paidCents: Int!
  "Charged minus paid: what is still owed."
  balanceCents: Int!
  transactions(year: Int): [Transaction!]!
}
extend type Vendor {
  chargedCents: Int!
  paidCents: Int!
  balanceCents: Int!
  transactions(year: Int): [Transaction!]!
}
# Unit: balanceCents, balanceStatus and transactions(year, personId) stay; transactions are now Transaction.

type Query {
  fundingDirectives: [FundingDirective!]!
  fundingDirective(id: ID!): FundingDirective
  transaction(id: ID!): Transaction
  "Newest first. sent: false lists what the accountant doesn't have yet."
  transactionGroups(from: Date, to: Date, sent: Boolean): [TransactionGroup!]!
  "By id or number (give one of them)."
  transactionGroup(id: ID, number: Int): TransactionGroup
}

input CreateFundingDirectiveInput {
  name: String!
  amountCents: Int!
  description: String
}
# UpdateFundingDirectiveInput: the same fields, all optional.

input TransactionInput {
  "Only when updating a group: the transaction to keep and change. Omitted: a new one."
  id: ID
  transacteeType: TransacteeType!
  transacteeId: ID!
  kind: TransactionKind!
  category: TransactionCategory
  amountCents: Int!
  vendorId: ID
  fundingDirectiveId: ID
  dueDate: Date
  description: String
  notes: String
  personId: ID
  paidBy: String
  method: PaymentMethod
  appliesToId: ID
}
input CreateTransactionGroupInput {
  date: Date!
  description: String!
  reference: String
  transactions: [TransactionInput!]!
}
# UpdateTransactionGroupInput: the same fields, all optional. A given list replaces the group's transactions.

type Mutation {
  createFundingDirective(input: CreateFundingDirectiveInput!): FundingDirective!
  updateFundingDirective(id: ID!, input: UpdateFundingDirectiveInput!): FundingDirective!
  deleteFundingDirective(id: ID!): FundingDirective!
  "Replaces the project's directives."
  setProjectFunding(projectId: ID!, fundingDirectiveIds: [ID!]!): Project!

  createTransactionGroup(input: CreateTransactionGroupInput!): TransactionGroup!
  updateTransactionGroup(id: ID!, input: UpdateTransactionGroupInput!): TransactionGroup!
  deleteTransactionGroup(id: ID!): TransactionGroup!
  "Locks the groups for good. Ones already sent keep their first date."
  markTransactionGroupsSent(ids: [ID!]!): [TransactionGroup!]!
  "Adds a group with the same transactions as negative amounts."
  reverseTransactionGroup(id: ID!, date: Date!, description: String): TransactionGroup!
  "Replaces which charges a payment covers. Also works once sent."
  setPaymentMatches(paymentId: ID!, matches: [PaymentMatchInput!]!): Transaction!
}
```

**Removed:** `UnitTransaction`, `unitTransaction(id)` and `create/update/deleteUnitTransaction`. The website doesn't use them.

## For the website: a project's Transactions section
What the user asked for (2026-12-27). The API has all of it; the website part isn't built.

- **Add charge** and **Add payment** instead of "Add bill". Each is added on its own: a payment doesn't have to start from a bill.
  - Both use `createTransactionGroup` with one transaction: `transacteeType: PROJECT`, `transacteeId`, `kind: CHARGE` or `PAYMENT`, `amountCents`, `vendorId?`. `description` is required on charges, optional on payments; the group always needs one.
  - A payment can pick a charge of the project (`appliesToId`), and then takes its vendor. Without one it's saved as credit: it counts in the project's `paidCents` but in no bill's. A payment above what a charge owes is fine too; the rest is credit.
  - List both: `transactions { kind amountCents description vendor { name } group { date } paidCents balanceCents unmatchedCents }`. Today the page only loads `kind: CHARGE`, so a payment on its own wouldn't show. Leave out negative amounts (reversals).
  - To match a payment later: `setPaymentMatches(paymentId, matches: [{ chargeId, amountCents }])`.
- **Add invoices**, in the same section: drop files or a folder, like the other documents.
  - Same `createDocumentUpload` and `createDocument`, with `type: INVOICE`, `resourceType: PROJECT`, `resourceId`. No type picker needed there.
  - List them with `documents(type: INVOICE)`. Without `type`, `Project.documents` still includes invoices, so the Documents section should leave them out, or they show twice.
  - Only admins see invoices, so show this part only to them. For anyone else `documents` leaves invoices out and their files answer 403.
  - `INVOICE` is a new `DocumentType`: run codegen and add its label to `DOCUMENT_TYPE_LABELS`.
  - An invoice can also belong to one charge: `resourceType: TRANSACTION` with the charge's id, read from `Transaction.documents`. It isn't in the project's list then.

## For the website: workflows (changed 2026-12-27)
- `WorkflowStep.isReady` is now false while its workflow waits for another, so `StepGraph.tsx` no longer has to check that itself (`isOpen`). `waitingOn` can then be empty.
- A workflow without steps isn't finished until it's completed (`actualEndDate`). It can be the `currentWorkflow`, with no `currentSteps`, and the next one waits for it if required.
- An archived workflow passes on what it required: the one after it waits for the one before.
- `moveWorkflow` needs `parentId`, `null` for first place; without it: BAD_USER_INPUT. The next workflow keeps "required" only if both links were, so reload the project's workflows after a move.
- Very big queries are refused (`src/limits.ts`). All of the website's fit; the biggest, `Projects`, is at 40% of the limit.

## For the website: removing, undo and reset while editing the plan
What the user asked for (2026-12-27): removing a step was too easy, with no warning and no way back. The API needs no change: edits stay a draft in `WorkflowLine.tsx` until Save.

- **Warning on remove:** removing a saved step or workflow asks first (`ConfirmDialog`, `tone="danger"`), from every remove button: `StepGraph.tsx` (the square and its card, also on phones) and `WorkflowItem.tsx`.
  - Name the item, and say what goes with it: a workflow's steps, and the done dates and vendor assignments of each.
  - Say it's only removed for good after Save, and can be undone until then.
  - No warning for a blank new item that closes by itself (`isBlank`).
- **Undo:** takes back the last change, one at a time, back to where editing started. It covers every edit: add, remove, move, link, text and dates.
  - Keep the earlier drafts in a list beside `draft`. All changes go through `setDraft` (`update`, `add`, `remove`, `move`), so one wrapper can record them. Typing in one field counts as one change, and a blank item that closes by itself as none.
  - Undoing a removal brings back the step with its links, place and dates. It keeps its id, so Save sees no change.
  - Announce it for screen readers, e.g. "Restored Pull the permit".
- **Reset:** puts everything back as it was when editing started, and stays in edit mode. Ask first, since it drops every change. Undo and Reset are disabled when there's nothing to undo.
- **Cancel** also drops everything without a word today: ask when there are changes.
- **After Save** it's final: the API deletes steps and workflows for good, so the dialog's "This can't be undone" stays. Clear the undo list once saved. If saving fails halfway, clear it too: some changes are saved by then, and new items have new ids.

## How it works
- `src/projects/workflowGraph.ts`: order, links and completion rules, as plain functions. `src/graphql/resolvers/projects.ts`: the resolvers. Every workflow or step change locks the project row, then checks the rules on the result.
- **Links table (`step_parents`),** not a column: several parents, real foreign keys, and a place for `is_required`. No path column (`ltree`): a workflow is small and always loaded whole.
- **No N+1:** workflows load with all their steps and links, and everything below is worked out in memory (measured before the ledger: 15 queries for one project and for 12). Transactions have no Prisma relation to units or projects, so a per-request loader like `src/graphql/documentsByResource.ts` loads them together. Totals are columns and add no queries.

## Steps (all done)
1. `prisma/schema.prisma` and the one migration (`projects_vendors_ledger`): generated SQL plus the rules by hand. Existing rows of the old ledger are copied over, each into its own group, before the old table is dropped, so it's safe even if production has entries.
2. `src/graphql/schema.graphql`, `codegen.ts`, `context.ts`, then `yarn generate`.
3. Resolvers: finish `vendors.ts`; new dates in `projects.ts` and `workflowGraph.ts`; replace `transactions.ts`; new `funding.ts`; `units.ts` and `src/ledger/balance.ts`.
4. `DATA_MODEL.md` and `README.md`.

## Checked (2026-12-26)
- **Migration:** tried first with sample ledger rows, in a transaction that was rolled back; then applied locally. No drift from the Prisma schema, and the same counts of units, people, buildings and documents.
- **Database rules:** each one broken on purpose, in rolled-back transactions.
- **API:** 279 checks on projects and 239 on vendors, funding and the ledger, including simultaneous changes and who sees what. Stored totals matched the transactions every time.
- **No N+1:** the same number of queries with 10 more projects, vendors, directives and 20 more groups: 17 for groups, 23 for projects, 24 for vendors, 19 for directives, 13 for units.
- **Unit tests:** updated for the new ledger, and all pass. Projects, workflows, steps, vendors, funding, tags and notes have their own. They use a fake database, so the migration's triggers and checks aren't covered by them.

## Later
- **Visibility:** decide who can see what, and enforce it in the API. For now any signed-in user can read projects, their documents and transactions, funding, vendors (their notes too) and tag names. Only admins change them. Project notes and invoices are already admin-only.
- **Budgets** are handled separately. For now a project only sends what was charged, paid and is still owed.
- The accountant export, the website, the real projects and vendors (only fake ones exist, in `seeds/sample-projects.json`), the deploy.
