# Data model

The database behind the Royal Palm Villas API: 29 models in PostgreSQL 16, defined in [`prisma/schema.prisma`](prisma/schema.prisma) and created by the migrations in [`prisma/migrations/`](prisma/migrations): `0_init` (live), then `projects_vendors_ledger` (local, for the next deploy).

- **Status (2026-12-26):** describes the local database. Production still has only `0_init`: no projects, vendors, funding or shared ledger yet (its ledger is the older `unit_transactions`).
- **GraphQL:** the API's GraphQL types follow these models, plus computed fields (see "Not stored"). The full GraphQL schema is [`src/graphql/schema.graphql`](src/graphql/schema.graphql).
- **Plans and decisions:** [`intents/`](intents), mainly [`buildings-committees.md`](intents/buildings-committees.md), [`people-management.md`](intents/people-management.md) and [`invites.md`](intents/invites.md).

## Overview

```mermaid
erDiagram
  Building ||--o{ Unit : has
  Building ||--o{ Committee : has
  Building ||--o{ Project : has
  Project ||--o{ Workflow : has
  Workflow |o--o| Workflow : "follows"
  Workflow ||--o{ WorkflowStep : has
  WorkflowStep ||--o{ StepParent : "comes after"
  WorkflowStep ||--o{ StepParent : "comes before"
  Unit ||--o{ UnitOwner : "owned by"
  Unit ||--o{ UnitResident : "lived in by"
  TransactionGroup ||--|{ Transaction : contains
  TransactionGroup |o--o| TransactionGroup : reverses
  User |o--o{ TransactionGroup : entered
  Transaction ||--o{ PaymentMatch : "payment covers charge"
  Vendor |o--o{ Transaction : "billed or paid"
  FundingDirective |o--o{ Transaction : "belongs to"
  FundingDirective ||--o{ ProjectFunding : funds
  Project ||--o{ ProjectFunding : "funded by"
  Vendor ||--o{ VendorCredential : has
  Project ||--o{ Note : has
  Project |o--o{ Completion : "done dates"
  Workflow |o--o{ Completion : "done dates"
  WorkflowStep |o--o{ Completion : "done dates"
  User |o--o{ Completion : marked
  User ||--o{ Note : wrote
  Tag ||--o{ Tagging : "used in"
  Project |o--o{ Tagging : tags
  Vendor |o--o{ Tagging : tags
  Document |o--o{ Tagging : tags
  Transaction |o--o{ Tagging : tags
  Vendor ||--o{ VendorAssignment : "works on"
  Project ||--o{ VendorAssignment : has
  Workflow |o--o{ VendorAssignment : "at this level"
  WorkflowStep |o--o{ VendorAssignment : "at this level"
  Person ||--o{ UnitOwner : owns
  Person ||--o{ UnitResident : "lives in"
  Person |o--o{ Transaction : "tied to"
  Committee ||--o{ CommitteeMember : seats
  Person ||--o{ CommitteeMember : "sits on"
  Role ||--o{ CommitteeMember : "held as"
  Person |o--o| User : "signs in as"
  User ||--o{ UserIdentity : "linked logins"
  User |o--o{ SignInLink : created
  Document ||--o{ DocumentSection : sections
```

- **Not in the diagram:** `Announcement` stands alone. `Document`, `Transaction` and `Note` point to their owner by type and id instead of a foreign key (see each model).
- **The models by area:**

  | Area | Models |
  |---|---|
  | Property | Building, Unit |
  | People | Person, UnitOwner, UnitResident |
  | Money | TransactionGroup, Transaction, FundingDirective, ProjectFunding |
  | Governance | Committee, Role, CommitteeMember |
  | Projects | Project, Workflow, WorkflowStep, StepParent, Completion |
  | Vendors | Vendor, VendorCredential, VendorAssignment |
  | Tags | Tag, Tagging |
  | Notes | Note |
  | Sign-in | User, UserIdentity, SignInLink |
  | Content | Announcement, Document, DocumentSection |

**Common to every table:**
- a UUID `id`
- `created_at`; and `updated_at`, except on `sign_in_links` and `user_identities`
- names in `snake_case` in the database and `camelCase` in Prisma and GraphQL

## Models

### Building (`buildings`)
A condominium building. There is one: Royal Palm Villas, 1821 Jefferson Avenue, Miami Beach, FL 33139.

| Field | Type | Notes |
|---|---|---|
| `name` | text | required, indexed |
| `street`, `city`, `state`, `zip` | text | required; GraphQL `address` joins them |
| `phone` | text? | |

Has units, committees and projects. It can't be deleted while it has any (`Restrict`), nor while documents belong to it (checked by the API).

### Unit (`units`)
| Field | Type | Notes |
|---|---|---|
| `building_id` | uuid | required; `Restrict` |
| `number` | text | e.g. "101"; **unique per building** (`building_id, number`) |
| `floor` | int | indexed |
| `charged_cents`, `paid_cents` | int | stored totals of its transactions, updated by triggers |

- Deleting a unit deletes its owner and resident rows.
- A unit with transactions can't be deleted (trigger).

### Person (`people`)
Anyone the association keeps a record of: owners, tenants, family, committee members.

| Field | Type | Notes |
|---|---|---|
| `name` | text | required |
| `email`, `phone` | text? | the email is used for invites |
| `photo_url` | text? | path of an avatar in the files bucket (`/files/avatars/...`) |
| `archived_at` | timestamp? | indexed; set when the person left (see "Archiving") |

**Delete vs archive:**
- **Delete is for mistakes.** It removes their ownerships, residences and committee seats (cascade) and unlinks their user account (`SetNull`). Transactions stay, with the person cleared.
- **Archive is for people who left:** nothing is deleted.

### UnitOwner (`unit_owners`)
A person owns a unit.

- Fields: `unit_id`, `person_id`, `owner_since` (date?).
- One row per unit and person.
- Deleted with either the unit or the person.

### UnitResident (`unit_residents`)
A person lives in a unit.

- Fields: `unit_id`, `person_id`, `resident_since` (date?), and `type`: `OWNER`, `TENANT` or `OTHER` (e.g. family).
- One row per unit and person.
- An owner who lives there has both a UnitOwner row and a UnitResident row of type `OWNER`.

### TransactionGroup (`transaction_groups`)
Transactions that happened together, e.g. one check or one bill. Every transaction is in one.

| Field | Type | Notes |
|---|---|---|
| `number` | int | unique, assigned by the database; gaps are possible |
| `date` | date | when the charges were posted or the payment was made |
| `year` | int | **generated** by the database from `date`; indexed |
| `description` | text | required |
| `reference` | text? | e.g. a check number |
| `created_by_id` | uuid? | the admin who entered it; `SetNull` |
| `sent_to_accountant_at` | timestamp? | set = locked for good |
| `reverses_group_id` | uuid? | unique; the group this one cancels |

### Transaction (`transactions`)
One charge or payment of a unit or a project: a single ledger for both. A project's line items are its charges.

| Field | Type | Notes |
|---|---|---|
| `group_id` | uuid | deleted with the group |
| `sort_order` | int | position in the group |
| `transactee_type`, `transactee_id` | `UNIT` / `PROJECT`, uuid | whose balance it changes; no foreign key, so triggers check it |
| `kind` | `CHARGE` / `PAYMENT` | |
| `category` | `MAINTENANCE` / `SPECIAL_ASSESSMENT` / `LATE_FEE` / `OTHER`? | |
| `amount_cents` | int | positive; negative only in a reversing group |
| `vendor_id` | uuid? | projects only: who billed or was paid; `Restrict` |
| `funding_directive_id` | uuid? | what the money belongs to; `Restrict` |
| `due_date` | date? | |
| `description` | text? | what it's for; required on a charge |
| `notes` | text? | |
| `person_id` | uuid? | e.g. the resident a fine is for; `SetNull` |
| `paid_by` | text? | free text, since the payer may not be in the system |
| `method` | `CHECK` / `ACH` / `CARD` / `OTHER`? | |

**Stored totals:** triggers add every transaction to its unit or project, its vendor and its directive. The transactions are the truth and the totals a copy.

### PaymentMatch (`payment_matches`)
How much of a payment covers a charge: `payment_id` (`Cascade`), `charge_id` (`NoAction`), `amount_cents`. One row per pair.

- A payment can cover several charges, and a charge can be paid by several payments. What a payment has left is credit.
- Not locked with the groups: a payment made ahead can be matched later, even after both were sent to the accountant. Matches change no amounts or totals.
- Reversing a group deletes the matches of its transactions, so a payment on a wrong charge becomes credit and can be matched to the right one. Deleting the reversal doesn't bring them back.

### FundingDirective (`funding_directives`)
Where money comes from: a special assessment, a budget, reserves.

- Fields: `name`, `amount_cents` (above 0), `description?`.
- Stored totals: `unit_charged_cents` and `unit_paid_cents` (charged to and collected from units), `project_charged_cents` and `project_paid_cents` (billed to and spent on projects).

### ProjectFunding (`project_funding`)
Links a directive to a project it pays for: `project_id`, `funding_directive_id`. One row per pair; deleted with either.

### Committee (`committees`)
One period of a committee type. Each new board is a new row, so history is kept.

| Field | Type | Notes |
|---|---|---|
| `building_id` | uuid | `Restrict` |
| `type` | `BOARD` / `DISCIPLINARY` / `BUILDING_MANAGEMENT` | |
| `name` | text | indexed, not unique |
| `description` | text | |
| `start_date` | date | **unique together with building and type** |
| `end_date` | date? | null = ongoing; ≥ `start_date` |
| `max_members` | int? | people serving at the same time; ≥ 1; null = no limit |

- **Seeded:** all three committees start 2027-01-01 with no end date.

  | Committee | Max members |
  |---|---|
  | BOARD | 12 |
  | DISCIPLINARY | 3 |
  | BUILDING_MANAGEMENT | no limit |
- **The current committee** of a type is the latest one started on or before today. If none has started, it's the earliest upcoming one.
- **Current seats** are seats that haven't ended, whether or not they've started; a seat drops off once its end date has passed. The same rule applies to `Committee.members`, `board` (without `asOf`) and `Person.committeeMemberships` (on the current committee of each type). An ended committee's members are its last ones. `board(asOf)` lists the seats serving on that day.

### Role (`roles`)
A position on a committee type.

| Field | Type | Notes |
|---|---|---|
| `code` | text | unique; `^[A-Z][A-Z0-9_]*$`, e.g. `BOARD_PRESIDENT` |
| `name` | text | the title shown, e.g. "President" |
| `description` | text | |
| `committee_type` | CommitteeType | the committee type the role belongs to |
| `max_holders` | int? | people in the role at the same time; ≥ 1; null = no limit |
| `sort_order` | int | display order within the committee |

**Seeded roles:**

| Committee | Roles (max holders) |
|---|---|
| BOARD | `BOARD_PRESIDENT` (1), `BOARD_VP` (1), `BOARD_TREASURER` (1), `BOARD_SECRETARY` (1), `BOARD_ASSOCIATE` |
| DISCIPLINARY | `DISCIPLINARY_CHAIR` (1), `DISCIPLINARY_MEMBER` |
| BUILDING_MANAGEMENT | `BUILDING_SUPERVISOR`, `BUILDING_MANAGEMENT_MEMBER` |

A role can't be deleted while it has seats, past ones included (`Restrict`).

### CommitteeMember (`committee_members`)
A seat: a person in a role on one committee.

| Field | Type | Notes |
|---|---|---|
| `committee_id` | uuid | deleted with the committee |
| `person_id` | uuid | deleted with the person |
| `role_id` | uuid | `Restrict` |
| `start_date`, `end_date` | date? | empty = the committee's own dates; end ≥ start |

**Rules,** checked by the API in a transaction that locks the committee row:
- **Fit:**
  - the role's `committee_type` matches the committee's type
  - the person isn't archived
  - board members own a unit
  - the dates are within the committee's period
- **Limits,** counted over seats whose dates overlap:
  - one seat per person per committee
  - at most `max_holders` per role
  - at most `max_members` per committee

To end a term and keep the history, set `end_date`. Deleting a seat removes the record.

### Project (`projects`)
A building project, e.g. a roof replacement. Plan and API: [`intents/projects.md`](intents/projects.md).

- Fields: `building_id` (`Restrict`), `slug` (unique, used in the URL), `name`, `summary`, `projected_start_date?`, `projected_end_date?`, `actual_start_date?`, `actual_end_date?`.
- `status`: `PENDING`, `ACTIVE` (default), `COMPLETED`, `CLOSED` or `CANCELLED`. People set it; nothing changes it automatically.
- `charged_cents`, `paid_cents`: stored totals of its transactions.
- **Ongoing** (janitor, landscaping) = no projected end date.
- Deleting a project deletes its workflows, steps and vendor assignments. It can't be deleted while it has transactions.

### Workflow (`workflows`)
A part of a project. A project's workflows form **one line**: each follows at most one other.

| Field | Type | Notes |
|---|---|---|
| `project_id` | uuid | deleted with the project |
| `parent_id` | uuid? | the workflow before it, in the same project; null = first |
| `parent_required` | boolean | default true: can't be completed before its parent |
| `name` | text | **unique per project** |
| `description` | text? | |
| `projected_start_date`, `projected_end_date` | date? | |
| `actual_start_date`, `actual_end_date` | date? | `actual_end_date` set = completed |
| `archived_at` | timestamp? | hidden from lists by default; keeps its place. The next workflow no longer waits for it, but still waits for what it required |

### WorkflowStep (`workflow_steps`)
- Fields: `workflow_id` (deleted with the workflow), `name` (**unique per workflow**), `description?`, `projected_start_date?`, `projected_end_date?`, `actual_start_date?`, `actual_end_date?` (set = done), `sort_order` (among steps side by side).
- Exactly one step per workflow has no parents: the starting step.

### StepParent (`step_parents`)
A link: a step comes after a parent step. A step can have several parents and several children, so branches can split and merge.

- Fields: `workflow_id`, `step_id`, `parent_id`, `is_required` (default true: the step can't be done before this parent).
- One row per step and parent; deleted with either step.
- `workflow_id` is repeated so the foreign keys keep both steps in the same workflow.

### Vendor (`vendors`)
A company or person the building works with. Plan: [`intents/vendors.md`](intents/vendors.md).

- Fields: `name`, `contact_name?`, `email?`, `phone?`, `website?`, `street?`, `city?`, `state?`, `zip?`, `notes?`.
- `archived_at?`: hidden from lists by default and can't get new assignments.
- `charged_cents`, `paid_cents`: what they billed and were paid, stored totals.
- Can't be deleted while it has assignments or transactions; archive it instead.

### VendorCredential (`vendor_credentials`)
A license, certification or insurance policy; deleted with the vendor.

- Fields: `type` (`LICENSE`, `CERTIFICATION`, `INSURANCE`, `OTHER`), `name`, `issuer?`, `number?`, `issued_date?`, `expires_date?`, `coverage_cents?` (bigint), `notes?`.

### VendorAssignment (`vendor_assignments`)
A vendor working on a project, one of its workflows, or one step.

- Fields: `vendor_id` (`Restrict`), `project_id`, `workflow_id?`, `step_id?`, `role`, `start_date?`, `end_date?`.
- Deleted with the project, workflow or step. The foreign keys keep the workflow in the project and the step in the workflow.

### Tag (`tags`)
A label shared by projects, vendors, documents and transactions. Plan: [`intents/tags.md`](intents/tags.md).

- Fields: `name` (unique, ignoring case), `description?`, `archived_at?` (stays on the records it's on, but can't be added to others).
- A tag in use can't be deleted (`Restrict`); archive it instead.

### Tagging (`taggings`)
One tag on one record: `tag_id`, and exactly one of `project_id?`, `vendor_id?`, `document_id?`, `transaction_id?`.

- One row per tag and record. Deleted with its record; `deleteDocument`, which keeps the row, removes them too.
- Tags can change on a transaction already sent to the accountant: they aren't part of the locked rows.
- A new taggable model gets its own column here.

### Completion (`completions`)
One due date of a repeating project, workflow or step, done.

- Fields: exactly one of `project_id?`, `workflow_id?`, `step_id?`; `due_date`, `completed_date` (when it was really done), `marked_by_id?` (`SetNull`).
- One row per record and due date. Deleted with its record.

**Repeats:** projects, workflows and steps have `repeat_start_date?`, `repeat_every?` and `repeat_unit?` (all three or none), e.g. 2027-01-31, 1, `MONTH`, plus `repeat_week?` for a weekday of the month: 1 to 4 for the first to fourth of the start date's weekday, -1 for the last. The API shows them as one `schedule`. Future due dates aren't stored: the API works them out, always from the first one, so month ends stay at the month's end. Late work moves nothing; only changing the schedule does.

### Note (`notes`)
A note an admin wrote on a record. A record can have many; each note is on exactly one. Only projects can have notes for now.

- Fields: `notable_type` (`PROJECT`), `notable_id`, `user_id` (who wrote it), `body`. All required.
- No foreign key to the record, so triggers check it exists and delete its notes with it. Another model needs an enum value, a case in `notes_check` and a delete trigger.
- An account that wrote notes can't be deleted (`Restrict`).
- Only admins read and write notes.

### User (`users`)
A sign-in account. A person can sign in only if their email has a row here.

| Field | Type | Notes |
|---|---|---|
| `email` | text | unique, lowercase |
| `name` | text? | |
| `is_admin` | boolean | default false |
| `person_id` | uuid? | unique: at most one account per person; `SetNull` |
| `invite_sent_at` | timestamp? | when the last invite was sent; null if added by hand |
| `deactivated_at` | timestamp? | when access was removed; the account is kept but can't sign in. Cleared when access is restored |
| `deactivated_by_id` | uuid? | the admin (`users`) who removed it; `SetNull` |

### UserIdentity (`user_identities`)
A Cognito login (Google or email and password) linked to a user on their first sign-in.

- Fields: `sub` (Cognito's id, unique) and `user_id`.
- Deleted with the user.

### SignInLink (`sign_in_links`)
A temporary guest link: view-only access for people without an account.

| Field | Type | Notes |
|---|---|---|
| `token_hash` | text | unique; only the hash is stored, never the token |
| `created_by_id` | uuid? | the admin who made it; `SetNull` |
| `recipient_email`, `note` | text? | |
| `expires_at` | timestamp | |
| `max_uses`, `use_count` | int | default 1 and 0 |
| `used_at`, `revoked_at` | timestamp? | |

### Announcement (`announcements`)
- Fields: `date` (indexed), `title`, `body`.
- No relations.

### Document (`documents`)
A file in the bucket or an outside link.

| Field | Type | Notes |
|---|---|---|
| `namespace_prefix` | text | a folder path of lowercase slugs, e.g. `bylaws/amendments` (checked) |
| `kind` | `FILE` / `LINK` | how it's stored |
| `type` | `GENERAL` / `MINUTE` / `FINANCIAL` / `LEGAL` / `NOTICE` / `OFFICIAL` / `INVOICE` | what it is; default `GENERAL` |
| `title`, `description` | text, text? | |
| `url` | text | `/files/...` for stored files, a full URL for links |
| `sort_order` | int | |
| `resource_type` | `UNIT` / `PERSON` / `BUILDING` / `COMMITTEE` / `PROJECT` / `VENDOR` / `TRANSACTION_GROUP` / `TRANSACTION`? | the owner's type; null = a generic document |
| `resource_id` | uuid? | the owner's id; set together with `resource_type` (checked) |
| `archived_at` | timestamp? | hidden from lists by default (`filterByStatus`) |
| `deleted_at` | timestamp? | set by `deleteDocument`; the API then treats the document as gone |

**Deleting is never final in the database:**
- `deleteDocument` only sets `deleted_at`. Every query leaves the document out, and every mutation answers NOT_FOUND, exactly as for an id that never existed. API clients can't tell it was kept.
- **Files are never deleted** from S3, including a file replaced by a new upload.
- **Uploads** live at `files/documents/<uuid>/<file name>`. Any file type, up to 25 MB; see [`intents/document-uploads.md`](intents/document-uploads.md).
- **Restoring** a deleted document is a database task (clear `deleted_at`).

**Owners:**
- **No foreign key:** `resource_id` points to a different table depending on `resource_type`. The API checks the owner exists, and refuses to delete an owner that still has documents.
- **Who can read:** unit and person documents are private to admins and that unit's or person's own account. Transaction group documents are for admins and guests; a transaction's documents follow the transaction (a unit's are private). Documents of type `INVOICE` are for admin accounts only, whatever they belong to. All others are open to any signed-in user.

### DocumentSection (`document_sections`)
A link to part of a document, e.g. one section of a statute.

- Fields: `document_id`, `label` (e.g. "§ 718.111"), `title`, `url`, `sort_order`.
- Deleted with the document.

## Enums

| Enum | Values |
|---|---|
| `ResidentType` | `OWNER`, `TENANT`, `OTHER` |
| `TransacteeType` | `UNIT`, `PROJECT` |
| `NotableType` | `PROJECT` |
| `RepeatUnit` | `DAY`, `WEEK`, `MONTH`, `YEAR` |
| `TransactionKind` | `CHARGE`, `PAYMENT` |
| `TransactionCategory` | `MAINTENANCE`, `SPECIAL_ASSESSMENT`, `LATE_FEE`, `OTHER` |
| `PaymentMethod` | `CHECK`, `ACH`, `CARD`, `OTHER` |
| `CommitteeType` | `BOARD`, `DISCIPLINARY`, `BUILDING_MANAGEMENT` |
| `ProjectStatus` | `PENDING`, `ACTIVE`, `COMPLETED`, `CLOSED`, `CANCELLED` |
| `VendorCredentialType` | `LICENSE`, `CERTIFICATION`, `INSURANCE`, `OTHER` |
| `DocumentKind` | `FILE`, `LINK` |
| `DocumentResourceType` | `UNIT`, `PERSON`, `BUILDING`, `COMMITTEE`, `PROJECT`, `VENDOR`, `TRANSACTION_GROUP`, `TRANSACTION` |
| `DocumentType` | `GENERAL`, `MINUTE`, `FINANCIAL`, `LEGAL`, `NOTICE`, `OFFICIAL`, `INVOICE` |

**GraphQL-only enums,** not stored:
- `PersonStatus`, `DocumentStatus`, `WorkflowStatus` and `VendorStatus`: `ACTIVE`, `ARCHIVED`, `ALL`, list filters
- `AccessStatus`: `NOT_INVITED`, `INVITED`, `EXPIRED`, `ACTIVE`
- `UnitRelation`: `OWNER`, `OWNER_RESIDENT`, `TENANT`, `OTHER`, used when saving a person

## Rules the database enforces
Added by hand to `0_init` and `projects_vendors_ledger`, because Prisma can't define them:

| Rule | Table |
|---|---|
| `year` generated from `date` | `transaction_groups` |
| `resource_type` and `resource_id` both set or both null | `documents` |
| `namespace_prefix` is a lowercase slug path | `documents` |
| `end_date >= start_date` | `committees`, `committee_members` |
| `max_members >= 1` | `committees` |
| `code` matches `^[A-Z][A-Z0-9_]*$` | `roles` |
| `max_holders >= 1` | `roles` |
| `slug` is a lowercase slug | `projects` |
| end date not before the start date, projected and actual each | `projects`, `workflows`, `workflow_steps` |
| end or expiry date not before the start or issue date | `vendor_assignments`, `vendor_credentials` |
| a step needs its workflow | `vendor_assignments` |
| `coverage_cents >= 0`; `amount_cents > 0` | `vendor_credentials`; `funding_directives` |
| tag names are unique ignoring case, and not blank | `tags` |
| exactly one of the record columns is set | `taggings` |
| `repeat_start_date`, `repeat_every` and `repeat_unit` are set together, `repeat_every > 0`; `repeat_week` is 1 to 4 or -1, with `MONTH` or `YEAR` only | `projects`, `workflows`, `workflow_steps` |
| exactly one of the record columns is set, one row per due date | `completions` |
| the text isn't blank; the record exists, and its notes are deleted with it (triggers) | `notes` |
| the unit or project exists, and can't be deleted while it has transactions (triggers) | `transactions`, `units`, `projects` |
| a payment is matched only to a charge of the same unit or project, neither reversed, and never for more than either amount; a matched one can't be moved or lowered below it (triggers) | `payment_matches`, `transactions` |
| amounts are negative in a reversing group and positive elsewhere (trigger) | `transactions` |
| a charge has a description | `transactions` |
| only projects' transactions have a vendor | `transactions` |
| a sent group and its transactions can't change; nor can the transactions of a reversed group (triggers) | `transaction_groups`, `transactions` |
| a group is reversed at most once, and a reversal can't be reversed | `transaction_groups` |
| stored totals follow every transaction (trigger) | `units`, `projects`, `vendors`, `funding_directives` |
| no circles, including through several rows (triggers that lock the project or workflow) | `workflows`, `step_parents` |
| one first workflow per project, one child per workflow (unique, nulls equal, checked at commit) | `workflows` |
| one starting step per workflow (trigger, checked at commit) | `workflow_steps`, `step_parents` |

**Also enforced by the database:**
- **Unique:**
  - `users.email`, `users.person_id`
  - `units (building_id, number)`
  - `unit_owners (unit_id, person_id)`, `unit_residents (unit_id, person_id)`
  - `committees (building_id, type, start_date)`
  - `roles.code`
  - `user_identities.sub`, `sign_in_links.token_hash`
- **Foreign keys:** each with the on-delete behavior described under its model.

**Enforced by the API only:**
- the seat rules (under CommitteeMember)
- the completion rules for steps and workflows ([`intents/projects.md`](intents/projects.md))
- document owners exist
- a project's transactions use only its own funding directives
- a vendor isn't assigned to the same place twice for overlapping dates
- archived people are hidden
- deleted documents are hidden

## Archiving
`people.archived_at` hides a person without deleting anything:
- **Hidden by default:**
  - lists: `people`, a unit's owners, residents and tenants, committee members, the board
  - counts: unit owner, resident and tenant counts
- **Shown with** `filterByStatus: ARCHIVED` or `ALL`.
- **Effects of being archived:**
  - they can't sign in
  - they can't get new unit links or committee seats
  - their account loses access to their units' private data
- **Still visible:** `person(id)` returns an archived person with their full history.
- **Undo:** unarchiving brings everything back.

## Not stored (computed by the API)
| GraphQL field | Worked out from |
|---|---|
| `Unit.ownerCount`, `residentCount`, `tenantCount` | counts of active people's rows, loaded with the units |
| `balanceCents` on Unit, Project and Vendor | the stored `charged_cents` minus `paid_cents`; positive means money is owed |
| `TransactionGroup.chargedCents`, `paidCents` | its transactions |
| `schedule` on Project, Workflow and WorkflowStep | the four `repeat_*` columns as a frequency, a day rule and a label |
| `nextDueDate` on Project, Workflow and WorkflowStep | the oldest due date of the schedule without a completion; null when it doesn't repeat, has ended or has none left |
| `UnitResident.isOwner`, `UnitOwner.isResident` | the other table |
| `Person.isMember` | an active person who owns a unit |
| `Person.access` | the user row: no row → NOT_INVITED; signed in → ACTIVE; invite sent more than 7 days ago → EXPIRED; otherwise INVITED |
| `Building.address` | street, city, state and zip |
| `Committee.isActive`, `CommitteeMember.isCurrent` | today against the dates |
| `board`, `BoardMember` | the current BOARD committee's seats, flattened for display |
| `Project.isOngoing` | no `projected_end_date` |
| `Transaction.paidCents`, `Transaction.balanceCents` | charges only: what is matched to it, and what is still owed (0 once reversed); null on payments and reversals |
| `Transaction.unmatchedCents` | payments only: what covers no charge yet |
| `Project.percentComplete`, `Workflow.percentComplete` | done steps ÷ all steps (a project leaves out archived workflows) |
| `Project.currentWorkflow`, `currentSteps` | the first active workflow that isn't finished and doesn't have to wait (finished: completed, or all its steps done; one without steps only once completed); the steps that can be done now, also in later workflows that don't have to wait (`parent_required`) |
| `WorkflowStep.isReady` | its required parents are done, and its workflow doesn't have to wait |
| `WorkflowStep.waitingOn`, `Workflow.currentSteps` | the steps' links and actual end dates, only within the workflow |
| `Document.url` | a full URL on the API for stored files |

## Changing the model
- **One migration per deploy.** All schema changes since the last API deploy go into a single new migration. It stays local, and is rewritten if the schema changes again, until it's deployed. After that it's never edited.
- **What's live, and since when:** "Live dates" in [`intents/deployment-plan.md`](intents/deployment-plan.md). Now: `0_init`. Next: `projects_vendors_ledger`.
- **How to:** the README's section 10. Rules Prisma can't define are SQL written by hand at the end of the migration.
- **Seeds:** [`scripts/seed.ts`](scripts/seed.ts) loads a JSON file in this shape into an empty database; see the README's "Seed data".
