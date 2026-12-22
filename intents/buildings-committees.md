# Buildings, committees and document types

**Status (2026-12-21):** **built on the API and live locally.**
- **Done:** the schema (folded into `0_init`), the resolvers, the seeds, and the local database moved over. The old `person_roles`, including the `BUILDING_SUPERVISOR` seat, became seats on the 2027 committees.
- **Checked:** typecheck, lint and format; an end-to-end check against a local API (46 checks, query counts logged); the seed loaded into an empty schema.
- **Still to do:** the production reset and the deploy.
- **What came out differently from the plan** is listed in "As built" at the end.
- It goes into the same `0_init` reset as [`people-management.md`](people-management.md) (`people.archived_at`) and [`invites.md`](invites.md) (`users.invite_sent_at`).
- The API agent builds the API, the seeds and the reset.
- The API contract below is the agreement with API clients. "API changes from before" lists what is renamed or removed.

## Decided by the user
- **Building:**
  - **Fields:** `name` (required, indexed), a structured address (`street`, `city`, `state`, `zip`, all required) and an optional `phone`.
  - **Units belong to a building.** For now the only building is **Royal Palm Villas, 1821 Jefferson Avenue, Miami Beach, FL 33139**. Units are queried through the building, with owner and resident counts.
- **Committees:**
  - **Types:** an enum, `BOARD`, `DISCIPLINARY`, `BUILDING_MANAGEMENT`.
  - **A committee is one period of a type:** `name`, `description`, `startDate` (required), `endDate` (optional, null means ongoing), `maxMembers` (optional).
  - **Uniqueness:** unique on **type + start date**. Names are indexed but not unique, because a type repeats over time (each new board is a new row, so history is kept).
  - **The default committee of a type** is the one with the latest start date on or before today. If none has started yet, it's the earliest upcoming one.
  - **Seeds:** all three start **2027-01-01** with no end date. Max members: BOARD **12**, DISCIPLINARY **3**, BUILDING_MANAGEMENT none.
  - **The max-members rule counts people serving at the same time** (overlapping dates). The API checks it inside a transaction that locks the committee row.
  - **Committees have documents.**
- **Roles all belong to a committee type.**
  - **A committee member is committee + person + role + their own start and end dates.** This replaces `person_roles`; the `isBoard` flag goes away (board = type BOARD).
  - **Roles (officers, plus a member role for each committee):**

    | Committee | Roles (max holders) |
    |---|---|
    | BOARD | `BOARD_PRESIDENT` (1), `BOARD_VP` (1), `BOARD_TREASURER` (1), `BOARD_SECRETARY` (1, new), `BOARD_ASSOCIATE` (no limit) |
    | DISCIPLINARY | `DISCIPLINARY_CHAIR` (1, new), `DISCIPLINARY_MEMBER` (new) |
    | BUILDING_MANAGEMENT | `BUILDING_SUPERVISOR`, `BUILDING_MANAGEMENT_MEMBER` (new) |
- **Document types:**
  - **A new enum `DocumentType`:** `GENERAL` (default), `MINUTE`, `FINANCIAL`, `LEGAL`, `NOTICE`, `OFFICIAL`. It's separate from `kind` (FILE / LINK).
  - **Existing documents:** the bylaws, the rules and the sublease form become `OFFICIAL`; the two Florida statute links become `LEGAL`.
  - **Owners:** documents can belong to a **BUILDING** or a **COMMITTEE**, as well as a UNIT or PERSON. They can be queried by resource type and id.
- **Queries stay simple and eager-loaded** (no N+1). The seeds match the new setup.

## Database (`prisma/schema.prisma`, folded into `0_init`)
```prisma
model Building {
  id, name String, street String, city String, state String, zip String, phone String?
  units Unit[], committees Committee[], createdAt, updatedAt
  @@index([name])
  @@map("buildings")
}

model Unit {
  // ...existing fields
  buildingId String @map("building_id") @db.Uuid  // required; onDelete: Restrict
  @@unique([buildingId, number])                  // replaces number @unique
  @@index([buildingId])
}

enum CommitteeType { BOARD DISCIPLINARY BUILDING_MANAGEMENT }

model Committee {
  id, buildingId (Restrict), type CommitteeType, name String, description String
  startDate DateTime @db.Date, endDate DateTime? @db.Date, maxMembers Int?
  members CommitteeMember[], createdAt, updatedAt
  @@unique([buildingId, type, startDate])  // "type + start date", per building
  @@index([name])
  @@map("committees")
}

model Role {        // isBoard removed
  // code (unique), name, description, maxHolders, sortOrder as today
  committeeType CommitteeType @map("committee_type")
}

model CommitteeMember {   // replaces PersonRole / person_roles
  id, committeeId (Cascade), personId (Cascade), roleId (Restrict)
  startDate DateTime? @db.Date, endDate DateTime? @db.Date
  @@index([committeeId, endDate]) @@index([personId])
  @@map("committee_members")
}

enum DocumentType { GENERAL MINUTE FINANCIAL LEGAL NOTICE OFFICIAL }
enum DocumentResourceType { UNIT PERSON BUILDING COMMITTEE }
model Document { type DocumentType @default(GENERAL) ... @@index([resourceType, resourceId, type]) }
```

**Check constraints**, added in the hand-written tail of `0_init`:
- `committees.end_date >= start_date`
- `committees.max_members >= 1`
- `committee_members.end_date >= start_date`
- `roles.code` matches `^[A-Z][A-Z0-9_]*$` (the role code format check from the earlier discussion)

## API contract (GraphQL)
```graphql
type Building {
  id: ID!
  name: String!
  street: String!
  city: String!
  state: String!
  zip: String!
  "Formatted, e.g. \"1821 Jefferson Avenue, Miami Beach, FL 33139\"."
  address: String!
  phone: String
  "Ordered by number; optionally one floor. ownerCount/residentCount come with them (one query)."
  units(floor: Int): [Unit!]!
  "All periods of a type (or all types), newest start first."
  committees(type: CommitteeType): [Committee!]!
  "The current committee of a type: latest started on or before asOf (default today), else the next upcoming one."
  committee(type: CommitteeType!, asOf: Date): Committee
  documents(type: DocumentType): [Document!]!
}

type Unit { ...; building: Building!; ownerCount: Int!; residentCount: Int! }

type Committee {
  id: ID!
  type: CommitteeType!
  name: String!
  description: String!
  startDate: Date!
  endDate: Date
  maxMembers: Int
  "True when today is within startDate–endDate."
  isActive: Boolean!
  building: Building!
  "By default only members serving now and active (not archived) people; by role order, then name."
  members(current: Boolean = true, filterByStatus: PersonStatus = ACTIVE): [CommitteeMember!]!
  documents(type: DocumentType): [Document!]!
}

type CommitteeMember {
  id: ID!
  personId: ID!
  name: String!
  email: String
  phone: String
  photoUrl: String
  person: Person!
  committee: Committee!
  role: Role!
  roleCode: String!
  "The role's name, e.g. \"President\"."
  title: String!
  startDate: Date
  endDate: Date
  isCurrent: Boolean!
  unitNumbers: [String!]!
}

type Role {
  id: ID!
  code: String!
  name: String!
  description: String!
  committeeType: CommitteeType!
  maxHolders: Int
  sortOrder: Int!
}

type Person {
  ...
  "The person's committee seats, by committee type then role order. By default only current ones."
  committeeMemberships(current: Boolean = true): [CommitteeMember!]!
}

type Query {
  "The buildings, by name (one for now)."
  buildings: [Building!]!
  "By id; without an id, the first building by name (Royal Palm Villas)."
  building(id: ID): Building
  committeeById(id: ID!): Committee
  "Documents of one building, committee, unit or person. Unit and person documents: admins, or your own unit or yourself (as today). Building and committee documents: any signed-in user."
  resourceDocuments(resourceType: DocumentResourceType!, resourceId: ID!, type: DocumentType): [Document!]!
  "Kept with the same shape: the current BOARD committee's members (asOf as in Building.committee)."
  board(asOf: Date): [BoardMember!]!
  # units(floor) and unit(number) stay; unit(number, buildingId) takes an optional buildingId.
}

type Mutation {
  createBuilding(input: CreateBuildingInput!): Building!
  updateBuilding(id: ID!, input: UpdateBuildingInput!): Building!
  "CONFLICT while it has units or committees."
  deleteBuilding(id: ID!): Building!
  "Starts a new period of a type (unique type + start date)."
  createCommittee(input: CreateCommitteeInput!): Committee!
  updateCommittee(id: ID!, input: UpdateCommitteeInput!): Committee!
  "CONFLICT while it has members or documents."
  deleteCommittee(id: ID!): Committee!
  addCommitteeMember(input: AddCommitteeMemberInput!): CommitteeMember!
  updateCommitteeMember(id: ID!, input: UpdateCommitteeMemberInput!): CommitteeMember!
  "Deletes the record. To end a term and keep history, set endDate instead."
  removeCommitteeMember(id: ID!): CommitteeMember!
  # createRole / updateRole take committeeType instead of isBoard.
  # createUnit takes buildingId. createDocument / updateDocument take type.
}
```

**`addCommitteeMember` rules,** checked in one transaction that locks the committee row (BAD_USER_INPUT or CONFLICT):
- **The role and the person:**
  - the role's `committeeType` must match the committee's type
  - the person must exist and not be archived
  - BOARD members must own a unit (as today)
- **Dates:**
  - the member's dates must fall within the committee's period
  - a missing start means the committee's start
  - the end can't be after the committee's end
- **Limits, counted over overlapping dates:**
  - the role's `maxHolders` within this committee (e.g. one President)
  - the committee's `maxMembers` (BOARD 12, DISCIPLINARY 3)
  - the same person can't hold overlapping seats in the same committee
- **Who:** admin only, like every mutation.

**No N+1:**
- `Building.units` loads units and their active-owner and active-resident counts in one query (`include: { _count: … }`). `Unit.ownerCount` and `residentCount` use the loaded counts, and fall back to a batched count when a unit comes from elsewhere.
- `committee(type)` is one query. `Committee.members` loads in one query per list, with the person, role and archive filter in a join.
- `documents` use the existing per-request batch loader, extended to BUILDING and COMMITTEE.
- The local test logs query counts to confirm all of this, like `people-management.md`.

## API changes from before
| Before | After |
|---|---|
| `Role.isBoard` | `Role.committeeType` |
| `RoleAssignment`, `Role.holders` | `CommitteeMember`, `Committee.members` (`Role.holders` is removed) |
| `Person.roles` | `Person.committeeMemberships` |
| `assignRole` / `updateRoleAssignment` / `removeRoleAssignment` | `addCommitteeMember` / `updateCommitteeMember` / `removeCommitteeMember` |
| `units(floor)` | unchanged; `building { units(floor) { … } }` is also available |
| `board` / `BoardMember` | unchanged shape; `BoardMember.id` is now the committee member id |
| documents | gain `type`; `resourceDocuments(...)` is new |

## Seeds (`scripts/seed.ts`, `local-seeds/seed.json`)
- **A `building` entry,** with the name, the structured address and no phone. Every unit gets that building.
- **`committees`:** the three types, all starting 2027-01-01, with descriptions and max members 12 / 3 / none.
- **`roles`** gain `committeeType`, and the new roles are added.
- **`roleAssignments` become `committeeMembers`** (`{ committee: "BOARD", person, role }`).
- **`documents`** gain `type`: OFFICIAL × 3, LEGAL × 2.

## Reset (local, then production with the user's OK)
**Why a transform:** the schema changes too much for a plain data-only restore (`person_roles` goes away, and units need a building). So a **one-off transform script** moves the existing data. That keeps everything entered since seeding: photos, edits, the `BUILDING_SUPERVISOR` assignment added on 2026-12-21, and sign-in links.

1. **Back up:** a full dump plus a data-only dump.
2. **Rebuild:** `DROP SCHEMA`, then `migrate deploy` with the new `0_init`.
3. **Restore the unchanged tables:** people, users, identities, owners, residents, transactions, announcements, documents (type set by namespace), sections, sign-in links.
4. **Add the new data:**
   - insert the building, then units with `building_id`
   - roles with `committee_type`, plus the new roles
   - the three committees
   - `person_roles` → `committee_members` (dates clamped to the committee start, 2027-01-01)
5. **Compare counts.**
6. **Production:** the same steps, then copy the local data across as before, and sync the dev bucket's `files/avatars/` to production.

## Verification
- **Checks:** typecheck, lint, format and codegen. Update the affected tests (roles, board, units, documents, people) and run the full suite.
- **Locally:**
  - `building { address units { number ownerCount residentCount } }` returns all 21 units, with the query count logged
  - `committee(type: BOARD)` returns the 2027 board now (upcoming), with its 7 members
  - every `addCommitteeMember` rule
  - `resourceDocuments` for each resource type
  - the seed builds an empty database from scratch

## As built (2026-12-21)
Details settled during the build; the contract above is otherwise as built.
- **Code:** `resolvers/buildings.ts`, `resolvers/committees.ts` (rules, `currentCommittee`, `Committee`, `CommitteeMember`, `personCommitteeFields`), `resolvers/roles.ts` (role CRUD only) and `resolvers/board.ts` (reads the BOARD committee).
- **Seat dates:** empty dates mean the committee's own. The move left them empty, since every old seat started before 2027.
- **Current seats, one rule everywhere** (changed 2026-12-21 at the user's request): `Committee.members(current: true)`, `board` (without `asOf`) and `Person.committeeMemberships(current: true)` list the seats that haven't ended, including seats that haven't started yet. Members and board read the committee's own period, so an ended committee shows its last members; people list seats on the current committee of each type. `board(asOf)` still means the seats serving on that day. Before, the people field was empty until 2027-01-01, and members and board showed only seats active on the committee's first day.
- **`updateCommitteeMember`** runs the same rules as `addCommitteeMember`, for example CONFLICT when reopening an ended seat would go over the limit.
- **`updateCommittee`:** BAD_USER_INPUT when a member's own dates would fall outside the new period.
- **Roles:**
  - `updateRole` can't change `committeeType` while anyone holds the role (CONFLICT)
  - `deleteRole` gives CONFLICT while the role has any seat, past ones included
  - role codes are checked by the API and the database
- **`boardMember(id)`** only returns seats on a BOARD committee that belong to active people.
- **`unit(number)` without `buildingId`:** BAD_USER_INPUT if several buildings have that number (never, while there's one building).
- **Measured query counts:**

  | Query | Database queries |
  |---|---|
  | `building` with 21 units, their counts and 3 committees | 8 |
  | `board` (7 seats) | 10 |
  | a committee's 3 members | 10 |

  Board and committee lists take the same number of queries whatever their size.
- **Concurrency:** two admins adding the last disciplinary seat at the same moment: one wins, the other gets CONFLICT.
- **Local move:** a one-off script set the old tables aside in another schema, applied `0_init`, and copied the rows across with `INSERT … SELECT`. It replaced the planned dump-and-restore, and kept every id. The counts matched; roles went from 5 to 9.
- **Production reset:** the same approach. It needs the user's OK and runs through `rpv-deploy`.

