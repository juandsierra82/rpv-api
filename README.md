# RPV API

GraphQL API for the Royal Palm Villas Condominiums website ([`rpv-frontend`](../rpv-frontend)).

**Stack:** Node.js 24+ (runs TypeScript directly, no build step) · Express 5 · Apollo Server 6 · GraphQL 17 · Prisma 7 · PostgreSQL 16

| Endpoint | What it does |
|---|---|
| `POST /graphql` | The GraphQL API. Opening it in a browser shows Apollo Sandbox (outside production). |
| `GET /health` | Checks the server and the database connection. |
| `GET /auth/me` | The current user for the Bearer token sent; 401 without a valid one (see section 9). |
| `GET /files/...` | Document files (e.g. `/files/bylaws/rpv-rules-and-regulations.pdf`) from `FILES_DIR`; 401 without a valid Bearer token. |

Plans and decisions are in [`intents/`](intents): the first version in [`intents/initial-mvp.md`](intents/initial-mvp.md), the board and roles in [`intents/board-and-roles.md`](intents/board-and-roles.md) (now committees: [`intents/buildings-committees.md`](intents/buildings-committees.md)), projects in [`intents/projects.md`](intents/projects.md), authentication in [`intents/authentication.md`](intents/authentication.md). Setting up and managing sign-in (AWS Cognito) by hand: [`AWS-Cognito-Management.md`](AWS-Cognito-Management.md).

---

## 1. Prerequisites

- Node.js 24 or newer (developed on Node 26), plus Yarn 1 (`yarn -v`)
- PostgreSQL 16. On this machine it already runs natively on **port 5434**. Clusters 12 and 14 use 5432 and 5433; check with `pg_lsclusters`.

## 2. Local database setup (one time)

Create a database role and a database for the app:

```bash
sudo -u postgres psql -p 5434 \
  -c "CREATE ROLE rpv WITH LOGIN PASSWORD 'rpv_local_dev';" \
  -c "CREATE DATABASE rpv OWNER rpv;"
```

This password is only for local development. Use a strong one anywhere else.

### Starting over: drop and recreate the database

While there is no real data, it's fine to throw the whole database away. This drops the database and the role, then creates them again, empty:

```bash
sudo -u postgres psql -p 5434 \
  -c "DROP DATABASE IF EXISTS rpv WITH (FORCE);" \
  -c "DROP ROLE IF EXISTS rpv;" \
  -c "CREATE ROLE rpv WITH LOGIN PASSWORD 'rpv_local_dev';" \
  -c "CREATE DATABASE rpv OWNER rpv;" \
  -c "DROP DATABASE IF EXISTS rpv_shadow WITH (FORCE);" \
  -c "CREATE DATABASE rpv_shadow OWNER rpv;"
```

`rpv_shadow` is a scratch database `yarn db:migrate` uses to check new migrations (section 10); set `SHADOW_DATABASE_URL` in `.env` (see `.env.example`).

`WITH (FORCE)` disconnects open sessions first, so stop `yarn dev` and close any psql or Prisma Studio windows anyway. Then run `yarn db:deploy` (section 4) to create the tables.

To keep the database and only wipe its tables, `yarn db:reset` is enough (no sudo needed).

## 3. Install and configure

```bash
yarn install          # also generates the Prisma client and GraphQL types
cp .env.example .env  # then edit if your database settings differ
```

`.env` settings:

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgresql://rpv:rpv_local_dev@localhost:5434/rpv?schema=public` | Postgres connection string |
| `PORT` | `4000` | HTTP port |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated browser origins allowed to call the API (the Vite dev server) |
| `NODE_ENV` | `development` | `production` turns off introspection/Sandbox and hides internal error details. This is the environment check (`isProduction` in `src/config/env.ts`): the server refuses to start in production with mock sign-in or with a user pool or S3 bucket that isn't production's, and anywhere else with production's (`src/config/productionOnly.ts`). |
| `MOCK_AUTH_SECRET` | (none, required) | Signs mock login tokens. At least 32 characters; generate with `openssl rand -base64 48` |
| `MOCK_TOKEN_TTL_SECONDS` | `3600` | Mock token lifetime. Set it low (e.g. `30`) to test expired tokens |
| `SIGN_IN_LINK_SECRET` | (none, required) | Signs sign-in link sessions (section 9). At least 32 characters; generate with `openssl rand -base64 48` |
| `AUTH_PROVIDER` | `mock` | `mock`: `login(email)` without a password (local only). `cognito`: real sign-in, the API accepts Cognito access tokens (section 9) |
| `API_URL` | `http://localhost:<PORT>` | This API's public address. Stored files (`/files/...`) are returned as full URLs on it (`Document.url`). Set it in production |
| `FRONTEND_URL` | `http://localhost:5173` | The website's address; sign-in links open `<FRONTEND_URL>/sign-in-link#token=…` |
| `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_DOMAIN` | (none) | Cognito settings, required with `AUTH_PROVIDER=cognito`. Locally: the `rpv-users-dev` pool, never production's (section 9). Not secrets. See [`AWS-Cognito-Management.md`](AWS-Cognito-Management.md) |
| `AWS_PROFILE`, `AWS_REGION` | (none) | The AWS sign-in used by the `aws` CLI and, for S3 files and Cognito invites, by the API (section 5, "Signing in to AWS") |
| `LOG_DB_QUERIES` | `true` | Log every SQL query Prisma runs (see section 5). `false` hides them |
| `FILES_DIR` | `storage/files` | Folder served at `/files/...` (git-ignored). The seed copies document files here |

## 4. Create the tables

The tables come from the migrations in `prisma/migrations/` (the first one, `0_init`, is what production has now; see "Live dates" in [`intents/deployment-plan.md`](intents/deployment-plan.md)):

```bash
yarn db:deploy        # applies any migrations the database doesn't have yet (also what production runs)
yarn db:reset         # drops ALL tables and data, then re-applies every migration
```

When an AI coding agent runs `db:reset`, Prisma refuses unless you've explicitly agreed, so expect it to ask you first.
A database created with the old `db:push` (before 2026-12-20) already has the tables: mark the baseline as applied once with `npx prisma migrate resolve --applied 0_init`.

The database starts out **empty**. Fill it with a seed file (below), GraphQL mutations (section 6), or psql (section 7).

### Seed data

```bash
yarn db:seed:local          # the real data: local-seeds/seed.json
yarn db:seed <file.json>    # any seed file in the same format
yarn db:seed seeds/sample-projects.json  # fake projects, after the data above
```

- **The real data stays out of git:** `data-assets/` (the source files: directory and PDFs), `local-seeds/` (the seed file built from them) and `storage/` (the files the API serves) are all git-ignored. `seeds/` is committed: `sample-projects.json` has invented projects, workflows, repeats, vendors, funding, tags, notes and project transactions, all named "Sample". It has no unit transactions, so it doesn't touch units' balances. For development only.
- **Runner:** [`scripts/seed.ts`](scripts/seed.ts) loads one JSON file in a single transaction: `people` (each with a `key`), `units` (owners and residents refer to people by key), `documents` (with a `type`), `users`, `roles` (with a `committeeType`), `committees` and `committeeMembers` (`{ "committee": type, "person": key, "role": code, "startDate"?, "endDate"? }`). A top-level `building` holds every unit and committee. The project part ([`scripts/seedProjects.ts`](scripts/seedProjects.ts): `tags`, `vendors`, `fundingDirectives`, `projects`, `transactionGroups`) can be in the same file or its own; on its own it goes to the building already in the database.
  - Emails are lowercased.
  - For a FILE document, the runner copies `file.source` to `FILES_DIR/file.storedAs`, and its URL becomes `/files/<storedAs>`.
- **It never overwrites:** it refuses to run while `units`, `people`, `users`, `documents`, `roles` or `buildings` have rows, or, for project data, `projects`, `vendors`, `tags`, `funding_directives` or `transaction_groups`. To re-seed, run `yarn db:reset` first.

## 5. Run the server

```bash
yarn dev      # restarts when a file changes
yarn start    # no file watching
```

```
RPV API ready:
  GraphQL  http://localhost:4000/graphql
  Health   http://localhost:4000/health
```

Check it:

```bash
curl -s http://localhost:4000/health
# {"status":"ok","database":"ok"}
```

### Signing in to AWS

Stored files (`FILES_STORAGE=s3`), uploads, invites and the `--profile rpv` commands use your AWS sign-in, which expires every few hours. First time on this machine: install the AWS CLI and create the `rpv` profile ([`AWS-Cognito-Management.md`](AWS-Cognito-Management.md), section 1).

```bash
aws sso login --profile rpv                 # opens the browser: check the code, then Allow
aws sts get-caller-identity --profile rpv   # shows your account when you're signed in
```

If no browser opens, use the link the command prints.

**Automatic with `yarn dev`:** with `FILES_STORAGE=s3` or `AUTH_PROVIDER=cognito`, `yarn dev` first checks your AWS session (`AWS_PROFILE`) and, if it has expired, runs `aws sso login`: approve it in the browser and the server starts. If that fails, the server starts anyway, but stored files, uploads and invites won't work. `yarn start` doesn't check.

### Logs

The server prints a line when each request starts (`→`) and when it ends (`←`). Each request gets a short id, and the SQL queries it runs carry the same id:

```
00:05:23.509 [56c4581c] → POST /graphql
00:05:23.599 [56c4581c]   prisma 15.1ms DELETE FROM "public"."units" WHERE ...
00:05:23.603 [56c4581c] ← 200 POST /graphql 95ms user=mock-user mutation { deleteUnit } NOT_FOUND "Record not found."
```

- **End line:** HTTP status, time taken, and the user id (or `anonymous`). For GraphQL it also shows the operation type, its name (if any) and root fields, then `ok` or each error's code and message.
- **Not logged:** request variables, response data, tokens, and SQL parameters (only the `$1` placeholders).
- **Unexpected errors** (`INTERNAL_SERVER_ERROR`) also print their stack trace.
- **Fewer lines:** set `LOG_DB_QUERIES=false` to hide the SQL. Prisma warnings are always shown.

## 6. Using the API with curl

Every GraphQL request is a `POST` to `/graphql` with a JSON body `{"query": "...", "variables": {...}}`.
The `Content-Type: application/json` header is **required**: Apollo blocks requests without it (CSRF protection).
Pipe the output through [`jq`](https://jqlang.org/) (`sudo apt install jq`) for readable JSON. It's optional.

Set a shortcut for this shell session:

```bash
API=http://localhost:4000/graphql
```

### Log in first

Everything except `login`, `redeemSignInLink`, `announcements` and `announcement` needs a token, sent as `Authorization: Bearer <token>`.
Without one, the API answers `401` with error code `UNAUTHENTICATED`.

```bash
TOKEN=$(curl -s $API -H 'Content-Type: application/json' \
  -d '{ "query": "mutation { login(email: \"you@example.com\") { token } }" }' | jq -r .data.login.token)
```

In local development, any email in the `users` table logs in without a password (other emails get `UNAUTHENTICATED`). Only admins can make changes (section 9). The token expires after `MOCK_TOKEN_TTL_SECONDS` (1 hour by default); log in again to get a new one.
To log out, just discard the token.

### Read

```bash
# Who am I?
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{ "query": "{ me { id name email isAdmin } }" }' | jq
# {"data":{"me":{"id":"mock-user","name":"Juan D Sierra","email":"baolwen@gmail.com","isAdmin":true}}}

# All units with their owners, tenants and everyone living there.
# Owners and residents carry the person's name, email and phone directly (no need to go through person).
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "{ units { number floor ownerCount residentCount tenantCount owners { name email phone isResident } tenants { name email phone } balanceCents balanceStatus } }"
}' | jq

# One unit by number
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "query ($number: String!) { unit(number: $number) { id number floor } }",
  "variables": { "number": "101" }
}' | jq

# Announcements (newest first) and generic documents grouped by path
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" \
  -d '{ "query": "{ announcements { id date title body } documentFolders { path name documents { kind title url } } }" }' | jq

# The current board, flattened for display (same fields as the frontend's BoardMember)
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" \
  -d '{ "query": "{ board { id name title unit email phone photoUrl } }" }' | jq
# {"data":{"board":[{"id":"…","name":"Juan D Sierra","title":"President","unit":"304",…}, …]}}

# The board on a past day, and one seat by id
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "query ($id: ID!) { board(asOf: \"2026-01-01\") { name title } boardMember(id: $id) { name title unit } }",
  "variables": { "id": "<a board seat id>" }
}' | jq

# People and user accounts
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" \
  -d '{ "query": "{ people { id name email phone } users { id email person { name } } }" }' | jq
```

### Create

The mutations return the new record. Use its `id` in the next calls.

```bash
# A unit
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: CreateUnitInput!) { createUnit(input: $input) { id number floor } }",
  "variables": { "input": { "number": "101", "floor": 1 } }
}' | jq

# A person
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: CreatePersonInput!) { createPerson(input: $input) { id name } }",
  "variables": { "input": { "name": "Jane Doe", "email": "jane@example.com", "phone": "(305) 555-0100" } }
}' | jq

# Make the person an owner, then also a resident, of the unit (use the ids returned above)
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: AddUnitOwnerInput!) { addUnitOwner(input: $input) { id name ownerSince } }",
  "variables": { "input": { "unitId": "<unit id>", "personId": "<person id>", "ownerSince": "2020-01-15" } }
}' | jq

# Or create the person in the same step: give "person" instead of "personId"
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: AddUnitResidentInput!) { addUnitResident(input: $input) { id personId name type } }",
  "variables": { "input": { "unitId": "<unit id>", "type": "TENANT", "person": { "name": "John Roe", "phone": "(305) 555-0123" } } }
}' | jq

curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: AddUnitResidentInput!) { addUnitResident(input: $input) { id residentSince type isOwner } }",
  "variables": { "input": { "unitId": "<unit id>", "personId": "<person id>", "residentSince": "2020-02-01", "type": "OWNER" } }
}' | jq

# A charge on a unit's ledger, then a payment toward it (amounts are in cents)
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: CreateTransactionGroupInput!) { createTransactionGroup(input: $input) { number transactions { id amountCents } } }",
  "variables": { "input": { "date": "2027-01-01", "description": "January maintenance", "transactions": [{ "transacteeType": "UNIT", "transacteeId": "<unit id>", "kind": "CHARGE", "category": "MAINTENANCE", "amountCents": 25000, "description": "January maintenance", "dueDate": "2027-01-15" }] } }
}' | jq

curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: CreateTransactionGroupInput!) { createTransactionGroup(input: $input) { number transactions { matches { amountCents charge { description } } unit { balanceCents } } } }",
  "variables": { "input": { "date": "2027-01-10", "description": "Maintenance payment", "reference": "1001", "transactions": [{ "transacteeType": "UNIT", "transacteeId": "<unit id>", "kind": "PAYMENT", "amountCents": 25000, "paidBy": "Jane Doe", "method": "CHECK", "appliesToId": "<charge id>" }] } }
}' | jq

# A user account linked to the person
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: CreateUserInput!) { createUser(input: $input) { id email person { name } } }",
  "variables": { "input": { "email": "jane@example.com", "name": "Jane Doe", "isAdmin": false, "personId": "<person id>" } }
}' | jq

# An announcement
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: CreateAnnouncementInput!) { createAnnouncement(input: $input) { id date title } }",
  "variables": { "input": { "date": "2027-01-14", "title": "Board Meeting", "body": "Monthly board meeting at 7:00 PM." } }
}' | jq

# A generic document (kind FILE for a PDF, LINK for an external page)
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: CreateDocumentInput!) { createDocument(input: $input) { id namespacePrefix folderName kind title url } }",
  "variables": { "input": { "namespacePrefix": "bylaws", "kind": "FILE", "title": "Bylaws", "url": "/docs/bylaws/bylaws.pdf", "sortOrder": 1 } }
}' | jq

# A document that belongs to a unit (resourceType PERSON + a person id for a person)
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: CreateDocumentInput!) { createDocument(input: $input) { id unit { number } } }",
  "variables": { "input": { "namespacePrefix": "leases", "kind": "FILE", "title": "Lease 2027", "url": "/docs/leases/101-2027.pdf", "resourceType": "UNIT", "resourceId": "<unit id>" } }
}' | jq
```

### Update and delete

Updates change only the fields you send. Sending `null` clears an optional field (e.g. `phone`); required fields can't be set to `null`.

```bash
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($id: ID!, $input: UpdatePersonInput!) { updatePerson(id: $id, input: $input) { id name phone } }",
  "variables": { "id": "<person id>", "input": { "phone": "(305) 555-0199" } }
}' | jq

curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($id: ID!) { deleteAnnouncement(id: $id) { id title } }",
  "variables": { "id": "<announcement id>" }
}' | jq
```

Deleting a unit or person also deletes their ownership and residence records. Deleting a person unlinks (but keeps) their user account.

**People: save, archive, delete** (`intents/people-management.md`):

- `savePerson(input)` creates (no `id`) or updates (with `id`) a person and **adds** unit links in one transaction. `units: [{ unitId, relation: OWNER | OWNER_RESIDENT | TENANT | OTHER, since }]`; units the person is already linked to are left alone.
- `archivePerson(id, archivedAt?)` is for people who left. It sets `archivedAt` (default now) and hides the person, their unit links and roles everywhere: `people`, `Unit.owners/residents/tenants`, the unit counts, `Role.holders` and the board. Nothing is deleted. `unarchivePerson(id)` brings them back.
- Lists take `filterByStatus: ACTIVE | ARCHIVED | ALL` (default `ACTIVE`), e.g. `people(filterByStatus: ARCHIVED)`. `person(id)` finds anyone, with their full history.
- `deletePerson(id)` is for mistakes: permanent, removes their links, roles and photo.

```bash
curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
  "query": "mutation ($input: SavePersonInput!) { savePerson(input: $input) { id name ownedUnitNumbers residenceUnitNumbers } }",
  "variables": { "input": { "name": "Ana Ruiz", "phone": "(305) 555-0123", "units": [ { "unitId": "<unit id>", "relation": "OWNER_RESIDENT", "since": "2024-03-01" } ] } }
}' | jq
```

### All operations

| Model | Queries | Mutations |
|---|---|---|
| Auth | `me`, `signInLinks` | `login` (mock only), `createSignInLink`, `redeemSignInLink`, `revokeSignInLink` |
| User | `users`, `user(id)` | `createUser`, `updateUser`, `deleteUser` |
| Person | `people(filterByStatus)`, `person(id)` | `savePerson`, `archivePerson`, `unarchivePerson`, `createPerson`, `updatePerson`, `createPersonPhotoUpload`, `deletePerson` |
| Building | `buildings`, `building(id)`, `Building.units` / `committees` / `committee(type)` / `documents` | `createBuilding`, `updateBuilding`, `deleteBuilding` |
| Unit | `units(floor)`, `unit(number, buildingId)` | `createUnit`, `updateUnit`, `deleteUnit` |
| Unit owner | via `Unit.owners` / `Person.ownerships` | `addUnitOwner`, `updateUnitOwner`, `removeUnitOwner` |
| Unit resident | via `Unit.residents` / `Person.residences` | `addUnitResident`, `updateUnitResident`, `removeUnitResident` |
| Ledger | `transaction(id)`, `transactionGroups(from, to, sent)`, `transactionGroup(id, number)`; `transactions` and `balanceCents` on Unit, Project and Vendor | `createTransactionGroup`, `updateTransactionGroup`, `deleteTransactionGroup`, `markTransactionGroupsSent`, `reverseTransactionGroup` |
| Funding | `fundingDirectives`, `fundingDirective(id)`, `Project.fundingDirectives` | `createFundingDirective`, `updateFundingDirective`, `deleteFundingDirective`, `setProjectFunding` |
| Vendor | `vendors(filterByStatus)`, `vendor(id)`, `Vendor.credentials` / `assignments`, `vendorAssignments` on Project, Workflow and WorkflowStep | `createVendor`, `updateVendor`, `archiveVendor`, `unarchiveVendor`, `deleteVendor`, `addVendorCredential`, `updateVendorCredential`, `removeVendorCredential`, `assignVendor`, `updateVendorAssignment`, `removeVendorAssignment` |
| Tag | `tags(filterByStatus)`; `tags` on Project, Vendor, Document and Transaction; `tagIds` filter on `projects`, `vendors`, `documents` and `transactionGroups` | `createTag`, `updateTag`, `archiveTag`, `unarchiveTag`, `deleteTag`, `setTags` |
| Note | `Project.notes` | `addNote`, `updateNote`, `deleteNote` |
| Repeats | `schedule`, `nextDueDate`, `completions` on Project, Workflow and WorkflowStep | `addCompletion`, `removeCompletion` |
| Role | `roles`, `role(code)`, `Role.holders(current)` | `createRole`, `updateRole`, `deleteRole` |
| Committee | `committeeById(id)`, `Committee.members(current)` | `createCommittee`, `updateCommittee`, `deleteCommittee` |
| Committee member | `Committee.members`, `Person.committeeMemberships(current)` | `addCommitteeMember`, `updateCommitteeMember`, `removeCommitteeMember` |
| Board | `board(asOf)`, `boardMember(id)` | via the BOARD committee's members |
| Project | `projects(buildingId)`, `project(id, slug)`, `Building.projects`, `Project.currentWorkflow` / `currentSteps` | `createProject`, `updateProject`, `deleteProject` |
| Workflow | `workflow(id)`, `Project.workflows(filterByStatus)` | `createWorkflow`, `updateWorkflow`, `moveWorkflow`, `archiveWorkflow`, `unarchiveWorkflow`, `deleteWorkflow` |
| Workflow step | `Workflow.steps` / `currentSteps`, `WorkflowStep.parents` / `children` / `waitingOn` | `createWorkflowStep`, `updateWorkflowStep`, `deleteWorkflowStep`, `setWorkflowStepLinks` |
| Access (invites) | `Person.access` | `invitePerson`, `resendInvite`, `removeAccess`, `restoreAccess` |
| Announcement | `announcements`, `announcement(id)` | `createAnnouncement`, `updateAnnouncement`, `deleteAnnouncement` |
| Document | `documents(namespacePrefix)`, `document(id)`, `documentFolders(namespacePrefix)`, `resourceDocuments(resourceType, resourceId, type)`, `Unit.documents`, `Person.documents` | `createDocumentUpload`, `createDocument`, `updateDocument`, `archiveDocument`, `unarchiveDocument`, `deleteDocument`, `addDocumentSection`, `updateDocumentSection`, `removeDocumentSection` |

The full schema with descriptions is in [`src/graphql/schema.graphql`](src/graphql/schema.graphql). Apollo Sandbox at http://localhost:4000/graphql lets you browse it and build queries in the browser.

Errors come back in `errors[].extensions.code`:

| Code | When |
|---|---|
| `UNAUTHENTICATED` (HTTP 401) | No token, an invalid token, or an expired one; logging in with an email that has no account; a Cognito sign-in whose email isn't in `users`; a sign-in link that's wrong, used, revoked or expired. The whole request is rejected |
| `FORBIDDEN` (HTTP 403) | A mutation by anyone but an admin account; `users` / `user` for anyone who can't see everything; `signInLinks` for non-admins; `login` with `AUTH_PROVIDER=cognito`; `transactionGroups` / `transactionGroup` for anyone who can't see everything; a unit's `transaction(id)` or a unit's or person's `document(id)` that isn't yours (section 9) |
| `BAD_USER_INPUT` | An invalid value passed in `variables` (e.g. date `2027-02-30`), an id that isn't a UUID, a referenced unit or person that doesn't exist, `null` for a required field, an amount of 0 or less, a payment for a charge of another unit or project, an unknown role code, a board role for someone who owns no unit, or `serviceEnd` before `serviceStart` |
| `GRAPHQL_VALIDATION_FAILED` | The same kind of invalid value written straight into the query text instead of passed as a variable |
| `NOT_FOUND` | Update or delete of a record that doesn't exist |
| `CONFLICT` | Duplicate unit number, user email, or owner/resident link; a tag name already taken (ignoring case), or deleting a tag in use; changing a transaction group already sent to the accountant; deleting a unit, project, vendor or funding directive that still has transactions, or a unit that still has documents, or a person that still has documents; deleting a role that is assigned; a role already full (`maxHolders`) or held by the same person for an overlapping period |

Outside production, errors also include a `stacktrace` for debugging.

## 7. Accessing the database from the terminal

### psql

```bash
yarn db:psql                                  # opens psql using DATABASE_URL from .env
psql "postgresql://rpv:rpv_local_dev@localhost:5434/rpv"   # same thing, without yarn
yarn db:psql -c 'SELECT number, floor FROM units ORDER BY number;'   # run one command and exit
```

Useful commands inside psql:

| Command | What it does |
|---|---|
| `\dt` | list tables |
| `\d units` | show a table's columns, indexes and foreign keys |
| `\x auto` | switch to vertical output for wide rows |
| `\q` | quit |

Table and column names are snake_case in the database (`unit_owners.owner_since`); the GraphQL API uses camelCase.

```sql
-- Owners and residents of every unit
SELECT u.number, p.name, 'owner' AS role, o.owner_since AS since
  FROM unit_owners o JOIN units u ON u.id = o.unit_id JOIN people p ON p.id = o.person_id
UNION ALL
SELECT u.number, p.name, 'resident', r.resident_since
  FROM unit_residents r JOIN units u ON u.id = r.unit_id JOIN people p ON p.id = r.person_id
ORDER BY number, role, name;

-- Latest announcements
SELECT date, title FROM announcements ORDER BY date DESC LIMIT 5;
```

### Prisma Studio

`yarn db:studio` opens a browser UI for viewing and editing rows.

## 8. Data model

The full reference (every model, field, rule and enum) is in [`DATA_MODEL.md`](DATA_MODEL.md). A summary:

```
users ──(0..1)── people ──< unit_owners    >── units
                   │    └─< unit_residents >──┘   │
                   └──< committee_members >── roles
buildings ──< units           │
          ├──< committees ──<─┘
          └──< projects ──< workflows ──< workflow_steps ──< step_parents
transaction_groups ──< transactions ── a unit or a project; optional vendor, funding directive, person
funding_directives ──< project_funding >── projects
vendors ──< vendor_assignments >── projects, workflows, steps
        └─< vendor_credentials
tags ──< taggings >── a project, vendor, document or transaction
notes ── a project; written by a user
announcements            documents ──< document_sections
```

| Table | Key columns |
|---|---|
| `users` | `email` (unique), `name`, `is_admin` (default false), `person_id` (optional, unique link to a person), `invite_sent_at` |
| `people` | `name`, `email`, `phone`, `photo_url` |
| `buildings` | `name` (indexed), `street`, `city`, `state`, `zip`, `phone` |
| `units` | `building_id`, `number` (unique per building, e.g. "101"), `floor` |
| `unit_owners` | `unit_id`, `person_id`, `owner_since`; one row per (unit, person) |
| `unit_residents` | `unit_id`, `person_id`, `resident_since`, `type` (`OWNER` / `TENANT` / `OTHER`); one row per (unit, person) |
| `transaction_groups` | `number` (assigned), `date`, `year` (generated), `description`, `reference`, `created_by_id`, `sent_to_accountant_at`, `reverses_group_id` |
| `transactions` | `group_id`, `transactee_type` (`UNIT` / `PROJECT`), `transactee_id`, `kind` (`CHARGE` / `PAYMENT`), `category`, `amount_cents`, `vendor_id`, `funding_directive_id`, `due_date`, `description`, `notes`, `person_id`, `paid_by`, `method` |
| `payment_matches` | `payment_id`, `charge_id`, `amount_cents` (how much of the payment covers the charge); unique pair |
| `funding_directives` | `name`, `amount_cents`, `description`, stored totals |
| `project_funding` | `project_id`, `funding_directive_id`; one row per pair |
| `vendors` | `name`, contact and address fields, `notes`, `archived_at`, stored totals |
| `vendor_credentials` | `vendor_id`, `type`, `name`, `issuer`, `number`, `issued_date`, `expires_date`, `coverage_cents`, `notes` |
| `vendor_assignments` | `vendor_id`, `project_id`, `workflow_id`, `step_id`, `role`, `start_date`, `end_date` |
| `tags` | `name` (unique, ignoring case), `description`, `archived_at` |
| `taggings` | `tag_id` and exactly one of `project_id`, `vendor_id`, `document_id`, `transaction_id` |
| `notes` | `notable_type` (`PROJECT`), `notable_id`, `user_id` (who wrote it), `body` |
| `completions` | exactly one of `project_id`, `workflow_id`, `step_id`; `due_date`, `completed_date`, `marked_by_id` |
| `announcements` | `date`, `title`, `body` |
| `documents` | `namespace_prefix` (indexed slug path), `kind` (`FILE` / `LINK`), `title`, `description`, `url`, `sort_order`, `archived_at`, `deleted_at`, `type` (`GENERAL` / `MINUTE` / `FINANCIAL` / `LEGAL` / `NOTICE` / `OFFICIAL` / `INVOICE`), `resource_type` (`UNIT` / `PERSON` / `BUILDING` / `COMMITTEE` / `PROJECT` / `VENDOR` / `TRANSACTION_GROUP` / `TRANSACTION`), `resource_id` |
| `document_sections` | `document_id`, `label` (e.g. "§ 718.111"), `title`, `url`, `sort_order`; deleted with their document |
| `committees` | `building_id`, `type` (`BOARD` / `DISCIPLINARY` / `BUILDING_MANAGEMENT`), `name`, `description`, `start_date`, `end_date`, `max_members`; unique (building, type, start date) |
| `roles` | `code` (unique, e.g. `BOARD_PRESIDENT`), `name` (the title), `description`, `committee_type`, `max_holders` (null = no limit), `sort_order` |
| `committee_members` | `committee_id`, `person_id`, `role_id`, `start_date`, `end_date` (dates, optional); deleted with their committee or person |
| `projects` | `building_id`, `slug` (unique), `name`, `summary`, `status`, `projected_start_date`, `projected_end_date`, `actual_start_date`, `actual_end_date`, `repeat_start_date`, `repeat_every`, `repeat_unit`, `repeat_week`, stored totals |
| `workflows` | `project_id`, `parent_id` (the one before it), `parent_required`, `name` (unique per project), `description`, `projected_start_date`, `projected_end_date`, `actual_start_date`, `actual_end_date`, `repeat_start_date`, `repeat_every`, `repeat_unit`, `repeat_week`, `archived_at` |
| `workflow_steps` | `workflow_id`, `name` (unique per workflow), `description`, `projected_start_date`, `projected_end_date`, `actual_start_date`, `actual_end_date`, `repeat_start_date`, `repeat_every`, `repeat_unit`, `repeat_week`, `sort_order` |
| `step_parents` | `workflow_id`, `step_id`, `parent_id`, `is_required`; one row per (step, parent) |

Every table has a UUID `id`, `created_at` and `updated_at`. A resident's `isOwner` field in GraphQL is worked out from `unit_owners`; it isn't stored.

**Ledger** (plan: [`intents/projects.md`](intents/projects.md)): one ledger of charges and payments for units and projects.
- **Whose:** `transacteeType` + `transacteeId`. A project's line items are its charges.
- **Amounts** are positive whole cents, and `kind` says which way they count. `balanceCents` is charges minus payments: what a unit owes, or what is still owed on a project or to a vendor. Triggers keep the totals on units, projects, vendors and funding directives.
- **Groups:** transactions that happened together (one check, one bill) share a `TransactionGroup` with a number, date and reference. They're saved together or not at all.
- **The accountant:** `transactionGroups(sent: false)` lists what they don't have yet. `markTransactionGroupsSent` locks groups for good; after that, `reverseTransactionGroup` corrects them with the same amounts negated.
- **Documents:** a project's charge needs at least one (`documents` in its input, files uploaded with `createDocumentUpload`), saved with it as `INVOICE`. Optional for payments; units' charges don't need any.
- **Payments** are matched to the charges they cover. `appliesToId` matches a payment to one charge as it's saved, up to what is owed, and takes the charge's vendor and funding directive unless given. `setPaymentMatches` splits or changes that, even once sent to the accountant; what isn't matched is credit. Reversing a charge or payment removes its matches. A charge with payments can't be deleted, nor a unit or project with transactions.
- **Description:** required on a charge (what it's for), optional on a payment.
- **People:** a unit's charge can also be tied to a person (`personId`), e.g. the resident who owes a fine: `Unit.transactions(personId: ...)`. Deleting the person keeps the transaction. `paidBy` is plain text, because the payer may not be in the system.

**Tags** (plan: [`intents/tags.md`](intents/tags.md)): admins keep one shared list of tags. `setTags(type, id, tagIds)` replaces all the tags of a project, vendor, document or transaction. `tagIds` on a list keeps the records that have all of those tags.

**Repeats:** a project, workflow or step can repeat: send `schedule: { startDate, frequency, on }`, e.g. `MONTHLY` on `SAME_WEEKDAY` from 2027-01-07 is the first Thursday of every month; `null` stops it. It comes back with a `label` ready to show. The API turns it into the `repeat_*` columns ([`src/projects/schedule.ts`](src/projects/schedule.ts)). `nextDueDate` is the oldest due date not done yet, so a date in the past is late. `addCompletion` marks a due date done and moves nothing else. A repeating step stays pending, and keeps its workflow open, until it gets an `actualEndDate`.

**Notes:** admins write any number of notes on a project (`addNote`); the caller becomes the author. Only admins see them: for anyone else `Project.notes` is empty. An account that wrote notes can't be deleted (`CONFLICT`).

**Documents:**
- **Path:** each document has one path, `namespacePrefix`: lowercase slugs joined by `/`, e.g. `bylaws` or `bylaws/amendments`. Many documents can share a path. Folder names come from the last segment (`sublease-templates` → "Sublease Templates"). Asking for `bylaws` also returns `bylaws/amendments`, but not `bylaws-old`.
- **Owner:** a document is generic (no resource), or belongs to one unit, person, building, committee, project, vendor, transaction or transaction group (`resourceType` + `resourceId`). `resourceDocuments(resourceType, resourceId, type?)` lists them; `type` (default `GENERAL`) says what kind of document it is, e.g. `MINUTE`. Only generic documents appear in `documents` and `documentFolders`. A unit's or person's documents appear under `Unit.documents` / `Person.documents`.
- **No foreign key:** `resourceId` points to a unit or a person depending on `resourceType`, so the database can't check it. The API checks the record exists, and refuses to delete a unit or person that still has documents (`CONFLICT`).
- **Uploads, archive, delete** (plan: [`intents/document-uploads.md`](intents/document-uploads.md)): admins upload any file type up to 25 MB straight to S3 with `createDocumentUpload`, then save the `filePath` as the document's url. `archiveDocument` hides a document from lists (`filterByStatus: ARCHIVED | ALL` shows it). `deleteDocument` only sets `deleted_at`: the API then hides the document everywhere, and its file stays in S3. Files that could run code in a browser (HTML, SVG, scripts) are served as downloads.
- **Sections:** a document can list links to its parts, e.g. the sections of a statute (`label` "§ 718.111", `title` "The association"). Read them with `Document.sections`, in `sortOrder`. Create them with the document (`sections` in `createDocument`) or one at a time (`addDocumentSection`).

**Buildings and committees** (plan: [`intents/buildings-committees.md`](intents/buildings-committees.md)):
- **Building:** `name`, a structured address (`street`, `city`, `state`, `zip`; `address` joins them) and an optional `phone`. Every unit belongs to one building; unit numbers are unique per building. The seed has one: Royal Palm Villas. `building` (no id) returns it; `Building.units` loads the units with their active owner and resident counts in one query.
- **Committees:** a committee is one period of a `CommitteeType` (`BOARD`, `DISCIPLINARY`, `BUILDING_MANAGEMENT`): `name`, `description`, `startDate`, optional `endDate` and `maxMembers`. One per (building, type, startDate). The seed starts all three on 2027-01-01 with no end; the board allows 12 members, disciplinary 3.
- **The current committee** of a type is the latest started on or before today, else the next upcoming one: `Building.committee(type, asOf?)` and `board(asOf?)`.
- **Roles belong to a committee type** (`committeeType`): the board has President, VP, Treasurer, Secretary (one each) and Associates; disciplinary a Chair (one) and Members; building management the Supervisor and Members. A role's `code` is unique: uppercase letters, digits and `_`.
- **Members** (`CommitteeMember`): a person in a role on one committee, with optional `startDate` / `endDate` (empty = the committee's own dates). Add them with `addCommitteeMember`; end a term with `updateCommitteeMember(id, { endDate })`.
- **Rules** (checked in a transaction that locks the committee, so two admins can't both take the last seat):
  - the role's committee type matches the committee; the person is active; board members own a unit
  - dates lie within the committee's period
  - counted among seats that overlap in time: a person holds one seat per committee, a role allows `maxHolders`, the committee `maxMembers`
  - a role or committee that still has seats can't be deleted (`CONFLICT`)
- **`board`:** the current BOARD committee's seats on that day (an upcoming committee shows its starting members), as `BoardMember` entries flattened for display: `id`, `name`, `title` (the role name), `unit` (e.g. "203, 204"), `email`, `phone`, `photoUrl`, plus `personId`, `roleCode`, `unitNumbers`, `serviceStart`, `serviceEnd` and `person`. Ordered by role, then name.
- **Membership isn't a seat:** `Person.isMember` is true when an active person owns a unit. `Person.committeeMemberships(current)` lists their seats.

**Invites** (plan: [`intents/invites.md`](intents/invites.md)): `invitePerson(personId, isAdmin)` creates the person's account and has Cognito email them a temporary password (valid 7 days). `resendInvite` sends a new one; `removeAccess` turns the sign-in off at once and keeps the account, its invite date and its notes, with `deactivatedAt` and `deactivatedBy`; `restoreAccess` undoes it. `Person.access` (admins only) gives `status` (`NOT_INVITED`, `INVITED`, `EXPIRED`, `ACTIVE` once they've signed in, `DEACTIVATED`), `isAdmin`, `invitedAt` and `inviteExpiresAt`. With mock sign-in nothing is emailed. Archived people can't sign in.

## 9. Authentication and permissions

The API takes Bearer tokens from one of two sign-in providers, chosen with `AUTH_PROVIDER`:
- **`mock`** (local development, the default): `login(email)` signs in any email in the `users` table, without a password. The token is a JWT signed with `MOCK_AUTH_SECRET` that expires after `MOCK_TOKEN_TTL_SECONDS`. The server refuses the mock in production.
- **`cognito`** (real sign-in): people sign in on Cognito's own pages, with Google or email + password. The frontend sends Cognito's **access token**. Passwords never reach this API.
  - **Only invited emails:** the first time a Cognito identity is seen, the API asks Cognito for its verified email and links it to the `users` row with that email (`user_identities`). Emails that aren't in `users` get `UNAUTHENTICATED`.
  - **Two user pools:** production uses `rpv-users`; local work uses `rpv-users-dev`, so local invites and access changes never touch real people. The server refuses to start with the wrong one (`src/config/productionOnly.ts`).
    - The website's `.env.local` must use the same pool as the API.
    - The dev pool has email + password sign-in only, no Google.
  - **Mock login off:** `login` is `FORBIDDEN` in this mode.
  - Plan and decisions: [`intents/authentication.md`](intents/authentication.md). AWS setup: [`AWS-Cognito-Management.md`](AWS-Cognito-Management.md).

**Users for now:** one, Juan D Sierra (`juandsierra82@gmail.com`), the only admin. The user is re-read on every request, so deleting a user or removing `isAdmin` takes effect at once.

**A Cognito token for curl:**
```bash
TOKEN=$(yarn -s auth:token --google)   # opens Google sign-in; leave out --google to choose on Cognito's page
```
The script prints a link. Sign in in the browser, and the token is printed to the terminal (it lasts 15 minutes). The API must run with `AUTH_PROVIDER=cognito` to accept it.

**Who can do what:**

| | Not signed in | Signed in | Admin | Sign-in link guest |
|---|---|---|---|---|
| `announcements`, `announcement` | yes | yes | yes | yes |
| Shared data: units, owners, residents, people (name, email, phone), board, roles, generic documents | no | yes | yes | yes |
| A unit's `balanceCents`, `transactions`, `documents` | no | only units they own or live in | yes | yes |
| Projects, vendors, funding directives, projects' transactions, and the list of tags | no | yes | yes | yes |
| Project notes, and invoices (documents of type `INVOICE`) with their files | no | no | yes | no |
| `transactionGroups`, `transactionGroup`, and their documents | no | no | yes | yes |
| A person's `documents` and `user` account | no | only their own | yes | yes |
| `users`, `user(id)` | no | no | yes | yes |
| Any mutation (creating, changing, deleting) | no | no | yes | no |
| `signInLinks`, `createSignInLink`, `revokeSignInLink` | no | no | yes | no |

- **Writes:** one check in [`src/graphql/authPlugin.ts`](src/graphql/authPlugin.ts) rejects every mutation from anyone but an admin (`FORBIDDEN`) before any resolver runs. Only `login` and `redeemSignInLink` are open, and new mutations are covered automatically.
- **Reads:** [`src/graphql/access.ts`](src/graphql/access.ts) decides per request. Lists don't fail on private fields: someone else's unit shows `balanceCents: null` and empty `transactions` / `documents`. Fetching one private record directly (`transaction(id)`, `document(id)`) is `FORBIDDEN`.
- **"Own units"** are the units the user's person owns (`unit_owners`) or lives in (`unit_residents`). A user without a person sees shared data only.
- **Files:** `/files/...` needs a token. A file follows the rule of the document it belongs to (403 otherwise), and an invoice's file is for admins, see [`src/fileAccess.ts`](src/fileAccess.ts).
- **Role-based permissions** (e.g. the treasurer editing the ledger) come later.

**Sign-in links:** sign someone in for 30 minutes as a **guest**: not an admin, sees the whole site and its files, can't change anything. Works with either provider.
1. An admin creates a link. The `url` is shown only once; send it to the person yourself (the API doesn't send email).
   ```bash
   curl -s $API -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{
     "query": "mutation { createSignInLink(input: { recipientEmail: \"guest@example.com\", note: \"audit\" }) { url link { id expiresAt } } }"
   }' | jq
   # url: http://localhost:5173/sign-in-link#token=…
   ```
2. The frontend's `/sign-in-link` page reads the token from the URL fragment (`#token=…`, which browsers never send to servers) and calls `mutation { redeemSignInLink(token: "…") { token expiresAt } }`. The returned token is used as `Bearer`. `me` then shows `name: "Guest"`, `isAdmin: false`, `readsEverything: true`, `signedInWithLink: true`.
- **Rules:** a link works for `maxUses` people (`createSignInLink(input: { maxUses: 10 })`, 1–50, default 1; each one gets their own session; `useCount` shows how many have), and everything ends 30 minutes after it was created. `revokeSignInLink(id)` ends it, and any session from it, immediately. `signInLinks` lists recent links.
- **Safety:** only a SHA-256 hash of the link's token is stored, and tokens are never logged. Sessions are JWTs signed with `SIGN_IN_LINK_SECRET` and re-checked against the link on every request. The request log shows them as `user=sign-in-link:<id>`.

**For the frontend:**
- **Sign-in:** an OIDC library (e.g. `oidc-client-ts`), with:
  - authority `https://cognito-idp.us-east-1.amazonaws.com/<COGNITO_USER_POOL_ID>`
  - `client_id` `<COGNITO_CLIENT_ID>`, `redirect_uri` `http://localhost:5173/auth/callback`
  - scope `openid email profile`, response type `code`

  Send the **access** token as `Bearer`.
- **Logout:** clear the tokens, then open `https://<COGNITO_DOMAIN>/logout?client_id=<COGNITO_CLIENT_ID>&logout_uri=http%3A%2F%2Flocalhost%3A5173%2F`.
- **`/sign-in-link` page:** reads `#token=…`, calls `redeemSignInLink`, and stores the returned token until `expiresAt`.
- **`me`:** has `isAdmin`, `readsEverything`, `signedInWithLink` and `personId`. Show editing controls only when `isAdmin` is true.
- **No database knowledge needed:** display pages use only fields without an "Admin/editing field" note in the schema. Lists come sorted. Examples:
  - `Unit.ownerCount` / `residentCount` / `tenantCount`
  - `Unit.balanceStatus` (`OWES` / `CREDIT` / `PAID_UP`)
  - `Transaction.signedAmountCents` (charges +, payments −)
  - `Project.isOngoing` (no projected end date)
  - `Transaction.paidCents` and `balanceCents`: how much of a bill is paid and still owed. Null on payments. A payment counts on a bill only once matched to it (`appliesToId`, or `setPaymentMatches`).
  - `Transaction.unmatchedCents`: what a payment has left as credit. `Transaction.matches` lists what covers what.
  - A project's bills: `project { chargedCents paidCents balanceCents transactions(kind: CHARGE) { description vendor { name } dueDate amountCents paidCents balanceCents } }`. `kind: PAYMENT` lists the payments; leave it out for both.
  - `Person.ownedUnitNumbers` / `residenceUnitNumbers` / `isOwner` / `isTenant`
  - `Document.url` is always a full URL, and `requiresSignIn` says when it needs the token.
- **Restricted data:** `Unit.balanceCents` can be `null`, and some lists can be empty. Mutations by non-admins get `FORBIDDEN` (HTTP 403), and `/files/...` can answer 403.

**The module, [`src/auth/`](src/auth):**
- `authService.ts`: the `AuthService` interface (`authenticate(req)`, optional `login(email)`), and `findAuthUser`, which reads a user from `users`.
- `mockAuthService.ts`: the mock provider.
- `cognitoAuthService.ts`: the Cognito provider (token check, email lookup, `user_identities`).
- `signInLinks.ts`: sign-in links, and `withSignInLinks`, which accepts their session tokens alongside the provider's.
- `middleware.ts`: runs `authenticate` on every request and stores the result in `res.locals.currentUser`, which becomes `currentUser` in the GraphQL context.
- `router.ts`: `GET /auth/me` (200 with the user, or 401).

## 10. Changing the schema

| You changed | Run |
|---|---|
| `prisma/schema.prisma` (database) | `yarn db:migrate`: asks for a name, writes a migration in `prisma/migrations/`, applies it and regenerates the Prisma client. Commit the migration with the schema change. |
| `src/graphql/schema.graphql` (API) | `yarn codegen`: regenerates the resolver types in `src/graphql/generated/` |

`yarn db:migrate` needs the `rpv_shadow` scratch database (section 2) and `SHADOW_DATABASE_URL`.

**One migration per deploy:** everything that changed since the last API deploy goes into a single migration.
- **None pending:** `yarn db:migrate` creates it.
- **One pending, and the schema changes again:** roll it back on your local database, delete its folder and create it again. `yarn db:reset` does the rollback too, but erases all local data.
- **Already in production:** never edit it. "Live dates" in [`intents/deployment-plan.md`](intents/deployment-plan.md) lists what's live.

Some things Prisma can't define are plain SQL at the end of `prisma/migrations/0_init/migration.sql` (and at the end of later migrations):
- **Generated columns,** like `transaction_groups.year`. The Prisma schema declares them with `@default(dbgenerated())`, and the SQL turns them into real generated columns.
- **Check constraints:** `documents` needs `resource_type` and `resource_id` both set or both empty, and its path must be in slug format.

To add new ones, run `npx prisma migrate dev --create-only`, add the SQL to the new migration, then `yarn db:migrate`.

The generated folders are git-ignored and are rebuilt on `yarn install`.

## 11. Tests

```bash
yarn test         # run all tests once
yarn test:watch   # re-run on file changes
yarn test:db      # the database's own rules, on a temporary Postgres
```

- **What:** [Vitest](https://vitest.dev) unit tests for every resolver, the Date/DateTime scalars, the error mapping, the balance calculation and the documents batch loader. They sit next to the code as `*.test.ts`.
- **No database:** Prisma is replaced by a fake client (`mockPrisma()` in [`src/test/helpers.ts`](src/test/helpers.ts)). The tests check which queries a resolver makes, how it validates input, and which GraphQL error codes it returns.
  - They don't cover real SQL, constraints or triggers: `yarn test:db` does.
- **`src/app.test.ts`** sends real requests to the app: sign-in, file access, rate limits, CORS and errors.
- **`yarn test:db`** runs the `*.db.test.ts` files (about 5 seconds): stored totals, locked groups, the triggers and checks, and moving the old ledger over.
  - It starts an empty Postgres in a temporary folder, applies every migration, gives each test file its own copy, and deletes it all at the end. It never uses `DATABASE_URL`.
  - It needs the Postgres 16 programs (`initdb`, `postgres`): from `/usr/lib/postgresql/16/bin`, the folder in `PG_BIN`, or the `PATH`.
  - Set it up in a test with `testDatabase()` from [`src/test/db/database.ts`](src/test/db/database.ts). Add a case for every new trigger or check.
- **Writing a test:** see the existing files, e.g. `src/graphql/resolvers/units.test.ts`. Call a resolver with `run(resolver, parent, args, mockContext(prisma))`, and check errors with `expectGraphQLError(promise, 'BAD_USER_INPUT')`.
- **`yarn deploy` runs both** and stops if a test fails, before it touches the server. `deploy/deploy-api.test.ts` fails if a check is removed from the script.
- **`yarn validate` also runs the unit tests.**

## 12. Scripts

| Script | What it does |
|---|---|
| `yarn dev` / `yarn start` | Run the server, with or without file watching |
| `yarn aws:login` | Sign in to AWS if the session has expired (`yarn dev` runs it first) |
| `yarn db:migrate` | Create and apply a migration after changing `prisma/schema.prisma` (section 10) |
| `yarn db:deploy` | Apply migrations the database doesn't have yet (production runs this on every deploy) |
| `yarn db:reset` | Drop all tables and data, then re-apply every migration |
| `yarn files:sync:dev` | Upload `storage/files/` to the dev bucket `royalpalmvillas-org-dev` (`files/`), e.g. after seeding new documents |
| `yarn files:sync:prod` | The same, to the production bucket `royalpalmvillas-org` |
| `yarn deploy` / `deploy:list` / `deploy:rollback` | Deploy the API to production, list releases, roll back ([`deploy/README.md`](deploy/README.md)) |
| `yarn test` / `yarn test:watch` | Run the unit tests (section 11) |
| `yarn test:db` | Run the database tests on a temporary Postgres (section 11) |
| `yarn auth:token [--google]` | Sign in on Cognito and print an access token for curl (section 9) |
| `yarn db:seed:local` / `yarn db:seed <file>` | Load seed data into an empty database (section 4) |
| `yarn db:psql` | psql on `DATABASE_URL` |
| `yarn db:studio` | Prisma Studio |
| `yarn generate` | Regenerate the Prisma client and GraphQL types |
| `yarn validate` | Type check, lint, Prettier check and tests. Run before committing. |

## 13. Project structure

```
AWS-Cognito-Management.md  setting up and managing sign-in (Cognito) by hand
intents/                 plans and decisions (initial-mvp.md, board-and-roles.md, authentication.md, deployment-plan.md)
prisma/
  schema.prisma          database models
  migrations/            SQL migrations, applied by `yarn db:deploy` (section 10)
prisma7.config.ts        Prisma CLI config (loads .env)
codegen.ts               GraphQL Code Generator config
vitest.config.ts         test runner config (vitest.db.config.ts for the database tests)
scripts/psql.ts          `yarn db:psql`
scripts/aws-login.ts     `yarn aws:login`: AWS sign-in before `yarn dev` (section 5)
scripts/seed.ts          `yarn db:seed` (section 4)
scripts/seedProjects.ts  its project part: vendors, funding, projects, transactions
scripts/cognito-token.ts `yarn auth:token`: a Cognito access token for curl (section 9)
seeds/                   committed fake seed data (section 4)
local-seeds/             real seed data (git-ignored)
data-assets/             real source files: directory, PDFs (git-ignored)
storage/files/           files served at /files with FILES_STORAGE=local (git-ignored)
Dockerfile               the API image used in production
deploy/                  production setup and deploy guide (deploy/README.md)
src/
  server.ts              entry point: starts HTTP server, handles shutdown
  app.ts                 Express app: CORS, JSON, auth, /health, /auth, /files, /graphql
  config/env.ts          reads and checks environment variables
  db/prisma.ts           Prisma client (pg driver adapter)
  auth/                  authentication: mock and Cognito providers, sign-in links (see section 9)
  fileAccess.ts          read rules for /files
  fileStore.ts           serves /files from a local folder or the S3 bucket
  logging/requestLogger.ts  request log lines and request ids (see section 5)
  ledger/balance.ts      balance and signed amounts
  ledger/ledgerRules.ts  checks on a group's transactions before saving
  projects/workflowGraph.ts  order, links and completion rules of workflows and steps
  projects/schedule.ts   due dates of things that repeat
  test/helpers.ts        test helpers: mock Prisma client, context, run()
  **/*.test.ts           unit tests next to the code they test (section 11)
  types/express.d.ts     type of res.locals (currentUser, requestLog)
  graphql/
    schema.graphql       GraphQL schema (source of truth for the API)
    schema.ts            builds the executable schema
    context.ts           per-request context type
    errors.ts            error formatting (Prisma error → GraphQL error codes)
    authPlugin.ts        rejects operations that need a token, and mutations by non-admins
    access.ts            read rules: who can see which unit's or person's private data
    loggingPlugin.ts     adds the operation and its result to the request log
    batchLoader.ts       collects one tick's ids into a single query (avoids N+1)
    documentsByResource.ts, assignmentsByProject.ts, transactionsByTransactee.ts  per-request batched lookups
    inputChecks.ts       shared name and date checks
    resolvers/           one file per area + custom Date/DateTime scalars
    generated/           resolver types (generated, git-ignored)
  generated/prisma/      Prisma client (generated, git-ignored)
```

## Deployment

Production runs on AWS Lightsail with Docker (API, Postgres, Caddy for HTTPS) and keeps document files in S3. How to deploy, roll back, restore a backup and reach the production database: [`deploy/README.md`](deploy/README.md). The plan and its status: [`intents/deployment-plan.md`](intents/deployment-plan.md).

Document files: locally `FILES_STORAGE=local` serves `storage/files/`; set `FILES_STORAGE=s3` and `S3_BUCKET=royalpalmvillas-org-dev` to use the **dev bucket** with your AWS sign-in (`AWS_PROFILE=rpv`). Local development never uses production's bucket (`royalpalmvillas-org`). After adding files locally, `yarn files:sync:dev` (and, for production, `yarn files:sync:prod`) uploads them.

Person photos (`intents/user-avatars.md`) need `FILES_STORAGE=s3`: `createPersonPhotoUpload` gives the browser a presigned POST for `files/avatars/<personId>/<uuid>.<ext>` (5 minutes, WebP/JPEG/PNG, at most 2 MB), the browser uploads straight to S3, and `updatePerson(photoUrl: photoPath)` checks the file and saves it, deleting the previous photo. Each bucket's CORS allows those POSTs from one origin only: `http://localhost:5173` (dev) and `https://royalpalmvillas.org` (production).
