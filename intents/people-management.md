# People management: save, archive, delete

**Status (2026-12-20):** API done and tested locally (50 checks); the local database was rebuilt with `archived_at` (counts unchanged). Not deployed yet: production needs the reset below. The frontend (Admin → People) builds on the contract in this file; change it here first if either side needs something different.

## Decided by the user
- **Delete is for mistakes:** permanent; removes the person and all their unit links (owner, tenant, other), roles and photo.
- **Archive is for people who left:** the person and everything linked to them stays in the database, but is hidden.
  - It works at the person level: an archived person's links don't show up as relationships anywhere (units, counts, roles, board).
  - `archivedAt` is a date and time, not a boolean.
- **Lists show active people by default.** The frontend asks for others with `filterByStatus: ACTIVE | ARCHIVED | ALL` (optional, default `ACTIVE`).
- **One operation, `savePerson`:** creates or updates personal info and **adds** unit links, in one transaction.
- **Out of scope (a later step):** ending or changing someone's owner or tenant status, e.g. when a unit is sold.
- **Schema change folded into `0_init`,** with local and production reset again; production wasn't in real use yet.

## API contract
```graphql
type Person {
  # ...existing fields
  "When the person was archived; null while active."
  archivedAt: DateTime
  "False while archived."
  isMember: Boolean!
}

enum PersonStatus {
  ACTIVE   # default everywhere
  ARCHIVED
  ALL
}

enum UnitRelation {
  OWNER          # owns, doesn't live there
  OWNER_RESIDENT # owns and lives there
  TENANT
  OTHER          # lives there without owning or renting, e.g. family
}

input SavePersonUnitInput {
  unitId: ID!
  relation: UnitRelation!
  "Owner since / resident since."
  since: Date
}

input SavePersonInput {
  id: ID           # omit to create
  name: String     # required when creating; can't be null when updating
  email: String    # null clears
  phone: String    # null clears
  photoUrl: String # null clears; uploads go through createPersonPhotoUpload (user-avatars.md)
  units: [SavePersonUnitInput!] # only ADDS links
}

type Query {
  people(filterByStatus: PersonStatus = ACTIVE): [Person!]!
  person(id: ID!): Person # finds archived people too
}

type Unit {
  owners(filterByStatus: PersonStatus = ACTIVE): [UnitOwner!]!
  residents(filterByStatus: PersonStatus = ACTIVE): [UnitResident!]!
  tenants(filterByStatus: PersonStatus = ACTIVE): [UnitResident!]!
  # ownerCount, residentCount and tenantCount count active people only
}

type Role {
  holders(current: Boolean = true, filterByStatus: PersonStatus = ACTIVE): [RoleAssignment!]!
}

type Mutation {
  savePerson(input: SavePersonInput!): Person!
  archivePerson(id: ID!, archivedAt: DateTime): Person!
  unarchivePerson(id: ID!): Person!
  deletePerson(id: ID!): Person!
}
```

All four mutations are for admin accounts only; anyone else gets FORBIDDEN.

**`savePerson`:**
- **Unit links:** `OWNER` makes an ownership record. `OWNER_RESIDENT` makes an ownership plus a residence of type OWNER. `TENANT` and `OTHER` make a residence.
- **Units already linked** to the person in any way are skipped; it never changes or removes a link.
- **It answers BAD_USER_INPUT, and saves nothing,** for:
  - an unknown `id` or unit
  - a unit listed twice
  - a missing name on create
  - adding units to an archived person ("Unarchive them first")
- **An archived person's info can still be edited.**
- **It returns the `Person`,** so the frontend can read `ownerships`, `residences`, `ownedUnitNumbers` and so on from the result.

**`archivePerson`:**
- `archivedAt` defaults to now and can't be in the future.
- Archiving an already archived person keeps the first date.
- An unknown id → BAD_USER_INPUT.

**`unarchivePerson`:** clears `archivedAt`; the person's links and roles show again.

**`deletePerson`:**
- Permanent. It removes the person's links and roles, unlinks their login account, keeps ledger entries without the person, and deletes their photo.
- CONFLICT while the person has documents.

**Hidden while archived:**
- They don't appear in `people` (default), `Unit.owners`, `residents` and `tenants` (default), the unit counts, `Role.holders` (default), or ever in `board` and `boardMember`.
- `addUnitOwner`, `addUnitResident` and `assignRole` reject them.
- Their login loses unit-based access to private data.

**History:** `person(id)` on an archived person still returns their own `ownerships`, `residences`, `ownedUnitNumbers`, `residenceUnitNumbers` and `roles`.

**Query cost:** the archive filter is part of each list's own database query, so archived rows are never loaded. Lists don't cause N+1 queries:
- all 21 units with their owners, residents, tenants and counts: 14 queries (one unit: 13)
- the people list with unit numbers: 8

## Reset still to do (production)
1. The user commits; the backend is deployed (`yarn deploy --yes`).
2. Through `rpv-deploy`, with the user's OK:
   - a fresh S3 backup of production
   - `DROP SCHEMA public CASCADE`, then `migrate deploy`
   - copy the local data into production, as at launch (without `sign_in_links` and `_prisma_migrations`)
   - `aws s3 sync` the dev bucket's `files/avatars/` to production, so photos uploaded locally work there
   - compare counts
