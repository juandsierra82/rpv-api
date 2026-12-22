# Data model

The database behind the Royal Palm Villas API: 15 models in PostgreSQL 16, defined in [`prisma/schema.prisma`](prisma/schema.prisma) and created by the migration [`prisma/migrations/0_init/migration.sql`](prisma/migrations/0_init/migration.sql).

- **Status:** current as of 2026-12-21, after buildings, committees, invites and document uploads were added.
- **GraphQL:** the API's GraphQL types follow these models, plus computed fields (see "Not stored"). The full GraphQL schema is [`src/graphql/schema.graphql`](src/graphql/schema.graphql).
- **Plans and decisions:** [`intents/`](intents), mainly [`buildings-committees.md`](intents/buildings-committees.md), [`people-management.md`](intents/people-management.md) and [`invites.md`](intents/invites.md).

## Overview

```mermaid
erDiagram
  Building ||--o{ Unit : has
  Building ||--o{ Committee : has
  Unit ||--o{ UnitOwner : "owned by"
  Unit ||--o{ UnitResident : "lived in by"
  Unit ||--o{ UnitTransaction : ledger
  Person ||--o{ UnitOwner : owns
  Person ||--o{ UnitResident : "lives in"
  Person |o--o{ UnitTransaction : "tied to"
  UnitTransaction |o--o{ UnitTransaction : "applies to"
  Committee ||--o{ CommitteeMember : seats
  Person ||--o{ CommitteeMember : "sits on"
  Role ||--o{ CommitteeMember : "held as"
  Person |o--o| User : "signs in as"
  User ||--o{ UserIdentity : "linked logins"
  User |o--o{ SignInLink : created
  Document ||--o{ DocumentSection : sections
```

- **Not in the diagram:** `Announcement` stands alone. `Document` points to its owner by type and id instead of a foreign key (see "Documents").
- **The models by area:**

  | Area | Models |
  |---|---|
  | Property | Building, Unit |
  | People | Person, UnitOwner, UnitResident |
  | Money | UnitTransaction |
  | Governance | Committee, Role, CommitteeMember |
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

Has units and committees. It can't be deleted while it has any (`Restrict`), nor while documents belong to it (checked by the API).

### Unit (`units`)
| Field | Type | Notes |
|---|---|---|
| `building_id` | uuid | required; `Restrict` |
| `number` | text | e.g. "101"; **unique per building** (`building_id, number`) |
| `floor` | int | indexed |

- Deleting a unit deletes its owner and resident rows.
- A unit with ledger entries can't be deleted (`Restrict` from `unit_transactions`).

### Person (`people`)
Anyone the association keeps a record of: owners, tenants, family, committee members.

| Field | Type | Notes |
|---|---|---|
| `name` | text | required |
| `email`, `phone` | text? | the email is used for invites |
| `photo_url` | text? | path of an avatar in the files bucket (`/files/avatars/...`) |
| `archived_at` | timestamp? | indexed; set when the person left (see "Archiving") |

**Delete vs archive:**
- **Delete is for mistakes.** It removes their ownerships, residences and committee seats (cascade) and unlinks their user account (`SetNull`). Ledger entries stay, with the person cleared.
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

### UnitTransaction (`unit_transactions`)
A unit's ledger: charges and payments.

| Field | Type | Notes |
|---|---|---|
| `unit_id` | uuid | `Restrict` |
| `kind` | `CHARGE` / `PAYMENT` | |
| `category` | `MAINTENANCE` / `SPECIAL_ASSESSMENT` / `LATE_FEE` / `OTHER`? | |
| `amount_cents` | int | always positive; `kind` gives the direction |
| `date`, `due_date` | date, date? | |
| `year` | int | **generated** by the database from `date`; indexed |
| `description`, `notes` | text? | |
| `person_id` | uuid? | e.g. the resident a fine is for; `SetNull` |
| `paid_by` | text? | free text, since the payer may not be in the system |
| `method` | `CHECK` / `ACH` / `CARD` / `OTHER`? | |
| `reference` | text? | e.g. a check number |
| `applies_to_id` | uuid? | another entry of the same unit (a payment toward a charge); `SetNull` |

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

### User (`users`)
A sign-in account. A person can sign in only if their email has a row here.

| Field | Type | Notes |
|---|---|---|
| `email` | text | unique, lowercase |
| `name` | text? | |
| `is_admin` | boolean | default false |
| `person_id` | uuid? | unique: at most one account per person; `SetNull` |
| `invite_sent_at` | timestamp? | when the last invite was sent; null if added by hand |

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
| `type` | `GENERAL` / `MINUTE` / `FINANCIAL` / `LEGAL` / `NOTICE` / `OFFICIAL` | what it is; default `GENERAL` |
| `title`, `description` | text, text? | |
| `url` | text | `/files/...` for stored files, a full URL for links |
| `sort_order` | int | |
| `resource_type` | `UNIT` / `PERSON` / `BUILDING` / `COMMITTEE`? | the owner's type; null = a generic document |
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
- **Who can read:** unit and person documents are private to admins and that unit's or person's own account. Building, committee and generic documents are open to any signed-in user.

### DocumentSection (`document_sections`)
A link to part of a document, e.g. one section of a statute.

- Fields: `document_id`, `label` (e.g. "§ 718.111"), `title`, `url`, `sort_order`.
- Deleted with the document.

## Enums

| Enum | Values |
|---|---|
| `ResidentType` | `OWNER`, `TENANT`, `OTHER` |
| `TransactionKind` | `CHARGE`, `PAYMENT` |
| `TransactionCategory` | `MAINTENANCE`, `SPECIAL_ASSESSMENT`, `LATE_FEE`, `OTHER` |
| `PaymentMethod` | `CHECK`, `ACH`, `CARD`, `OTHER` |
| `CommitteeType` | `BOARD`, `DISCIPLINARY`, `BUILDING_MANAGEMENT` |
| `DocumentKind` | `FILE`, `LINK` |
| `DocumentResourceType` | `UNIT`, `PERSON`, `BUILDING`, `COMMITTEE` |
| `DocumentType` | `GENERAL`, `MINUTE`, `FINANCIAL`, `LEGAL`, `NOTICE`, `OFFICIAL` |

**GraphQL-only enums,** not stored:
- `PersonStatus` and `DocumentStatus`: `ACTIVE`, `ARCHIVED`, `ALL`, list filters
- `AccessStatus`: `NOT_INVITED`, `INVITED`, `EXPIRED`, `ACTIVE`
- `UnitRelation`: `OWNER`, `OWNER_RESIDENT`, `TENANT`, `OTHER`, used when saving a person

## Rules the database enforces
Added in the hand-written tail of `0_init`, because Prisma can't define them:

| Rule | Table |
|---|---|
| `year` generated from `date` | `unit_transactions` |
| `resource_type` and `resource_id` both set or both null | `documents` |
| `namespace_prefix` is a lowercase slug path | `documents` |
| `end_date >= start_date` | `committees`, `committee_members` |
| `max_members >= 1` | `committees` |
| `code` matches `^[A-Z][A-Z0-9_]*$` | `roles` |
| `max_holders >= 1` | `roles` |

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
- document owners exist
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
| `Unit.balanceCents` | charges minus payments; positive means the unit owes money |
| `UnitResident.isOwner`, `UnitOwner.isResident` | the other table |
| `Person.isMember` | an active person who owns a unit |
| `Person.access` | the user row: no row → NOT_INVITED; signed in → ACTIVE; invite sent more than 7 days ago → EXPIRED; otherwise INVITED |
| `Building.address` | street, city, state and zip |
| `Committee.isActive`, `CommitteeMember.isCurrent` | today against the dates |
| `board`, `BoardMember` | the current BOARD committee's seats, flattened for display |
| `Document.url` | a full URL on the API for stored files |

## Changing the model
- **While production isn't in real use,** schema changes are folded into `0_init`, and both databases are rebuilt:
  1. Edit `prisma/schema.prisma`.
  2. Regenerate the migration with `npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script`.
  3. Keep the hand-written tail (generated columns and checks) at the end.
  4. Run `yarn generate`.
- **Moving data:** when the change is too big for a plain restore, as with committees, a one-off transform copies the data across.
- **Once the site is live:** changes become normal Prisma migrations instead (`prisma migrate dev`).
- **Seeds:** [`scripts/seed.ts`](scripts/seed.ts) loads a JSON file in this shape into an empty database; see the README's "Seed data".
