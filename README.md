# RPV API

GraphQL API for the Royal Palm Villas Condominiums website ([`rpv-frontend`](../rpv-frontend)).

**Stack:** Node.js 24+ (runs TypeScript directly, no build step) · Express 5 · Apollo Server 6 · GraphQL 17 · Prisma 7 · PostgreSQL 16

| Endpoint | What it does |
|---|---|
| `POST /graphql` | The GraphQL API. Opening it in a browser shows Apollo Sandbox (outside production). |
| `GET /health` | Checks the server and the database connection. |
| `GET /auth/me` | The current user. Returns a mock user until OAuth is connected (see section 9). |

The plan and decisions behind this first version are in [`initial-plan/initial-mvp.md`](initial-plan/initial-mvp.md).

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
  -c "CREATE DATABASE rpv OWNER rpv;"
```

`WITH (FORCE)` disconnects open sessions first, so stop `yarn dev` and close any psql or Prisma Studio windows anyway. Then run `yarn db:push` (section 4) to create the tables.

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
| `NODE_ENV` | `development` | `production` turns off introspection/Sandbox and hides internal error details |

## 4. Create the tables

There are **no migrations yet**. Until there is real data, `prisma/schema.prisma` is the one source of truth, and the database is synced to it directly:

```bash
yarn db:push          # creates or updates the tables to match prisma/schema.prisma
yarn db:reset         # drops ALL tables and data, then recreates them from the schema
```

`db:push` asks before making a change that would lose data (for example dropping a column). In that case, use `db:reset`.
When an AI coding agent runs `db:reset`, Prisma refuses unless you've explicitly agreed, so expect it to ask you first.
Once real data exists, switch to Prisma migrations (`prisma migrate dev`) so changes become reviewable SQL files.

The database starts out **empty**. There is no seed script yet; add data through GraphQL mutations (section 6) or with psql (section 7).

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

## 6. Using the API with curl

Every GraphQL request is a `POST` to `/graphql` with a JSON body `{"query": "...", "variables": {...}}`.
The `Content-Type: application/json` header is **required**: Apollo blocks requests without it (CSRF protection).
Pipe the output through [`jq`](https://jqlang.org/) (`sudo apt install jq`) for readable JSON. It's optional.

Set a shortcut for this shell session:

```bash
API=http://localhost:4000/graphql
```

### Read

```bash
# Who am I? (the mock user until OAuth is connected)
curl -s $API -H 'Content-Type: application/json' -d '{ "query": "{ me { id name email isAdmin } }" }' | jq
# {"data":{"me":{"id":"mock-user","name":"Royal Palm Resident","email":"resident@example.com","isAdmin":true}}}

# All units with their owners and residents
curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "{ units { number floor owners { ownerSince person { name email } } residents { residentSince isOwner person { name } } } }"
}' | jq

# One unit by number
curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "query ($number: String!) { unit(number: $number) { id number floor } }",
  "variables": { "number": "101" }
}' | jq

# Announcements (newest first) and documents grouped by folder
curl -s $API -H 'Content-Type: application/json' \
  -d '{ "query": "{ announcements { id date title body } documentFolders { name documents { kind title url } } }" }' | jq

# People and user accounts
curl -s $API -H 'Content-Type: application/json' \
  -d '{ "query": "{ people { id name email phone } users { id email person { name } } }" }' | jq
```

### Create

The mutations return the new record. Use its `id` in the next calls.

```bash
# A unit
curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "mutation ($input: CreateUnitInput!) { createUnit(input: $input) { id number floor } }",
  "variables": { "input": { "number": "101", "floor": 1 } }
}' | jq

# A person
curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "mutation ($input: CreatePersonInput!) { createPerson(input: $input) { id name } }",
  "variables": { "input": { "name": "Jane Doe", "email": "jane@example.com", "phone": "(305) 555-0100" } }
}' | jq

# Make the person an owner, then also a resident, of the unit (use the ids returned above)
curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "mutation ($input: AddUnitOwnerInput!) { addUnitOwner(input: $input) { id ownerSince } }",
  "variables": { "input": { "unitId": "<unit id>", "personId": "<person id>", "ownerSince": "2020-01-15" } }
}' | jq

curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "mutation ($input: AddUnitResidentInput!) { addUnitResident(input: $input) { id residentSince isOwner } }",
  "variables": { "input": { "unitId": "<unit id>", "personId": "<person id>", "residentSince": "2020-02-01" } }
}' | jq

# A user account linked to the person
curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "mutation ($input: CreateUserInput!) { createUser(input: $input) { id email person { name } } }",
  "variables": { "input": { "email": "jane@example.com", "name": "Jane Doe", "isAdmin": false, "personId": "<person id>" } }
}' | jq

# An announcement
curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "mutation ($input: CreateAnnouncementInput!) { createAnnouncement(input: $input) { id date title } }",
  "variables": { "input": { "date": "2027-01-14", "title": "Board Meeting", "body": "Monthly board meeting at 7:00 PM." } }
}' | jq

# A document (kind FILE for a PDF, LINK for an external page)
curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "mutation ($input: CreateDocumentInput!) { createDocument(input: $input) { id folder kind title url } }",
  "variables": { "input": { "folder": "Bylaws", "kind": "FILE", "title": "Bylaws", "url": "/docs/bylaws/bylaws.pdf", "sortOrder": 1 } }
}' | jq
```

### Update and delete

Updates change only the fields you send. Sending `null` clears an optional field (e.g. `phone`); required fields can't be set to `null`.

```bash
curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "mutation ($id: ID!, $input: UpdatePersonInput!) { updatePerson(id: $id, input: $input) { id name phone } }",
  "variables": { "id": "<person id>", "input": { "phone": "(305) 555-0199" } }
}' | jq

curl -s $API -H 'Content-Type: application/json' -d '{
  "query": "mutation ($id: ID!) { deleteAnnouncement(id: $id) { id title } }",
  "variables": { "id": "<announcement id>" }
}' | jq
```

Deleting a unit or person also deletes their ownership and residence records. Deleting a person unlinks (but keeps) their user account.

### All operations

| Model | Queries | Mutations |
|---|---|---|
| User | `me`, `users`, `user(id)` | `createUser`, `updateUser`, `deleteUser` |
| Person | `people`, `person(id)` | `createPerson`, `updatePerson`, `deletePerson` |
| Unit | `units(floor)`, `unit(number)` | `createUnit`, `updateUnit`, `deleteUnit` |
| Unit owner | via `Unit.owners` / `Person.ownerships` | `addUnitOwner`, `updateUnitOwner`, `removeUnitOwner` |
| Unit resident | via `Unit.residents` / `Person.residences` | `addUnitResident`, `updateUnitResident`, `removeUnitResident` |
| Announcement | `announcements`, `announcement(id)` | `createAnnouncement`, `updateAnnouncement`, `deleteAnnouncement` |
| Document | `documents(folder)`, `document(id)`, `documentFolders` | `createDocument`, `updateDocument`, `deleteDocument` |

The full schema with descriptions is in [`src/graphql/schema.graphql`](src/graphql/schema.graphql). Apollo Sandbox at http://localhost:4000/graphql lets you browse it and build queries in the browser.

Errors come back in `errors[].extensions.code`:

| Code | When |
|---|---|
| `BAD_USER_INPUT` | An invalid value passed in `variables` (e.g. date `2027-02-30`), an id that isn't a UUID, a referenced unit or person that doesn't exist, or `null` for a required field |
| `GRAPHQL_VALIDATION_FAILED` | The same kind of invalid value written straight into the query text instead of passed as a variable |
| `NOT_FOUND` | Update or delete of a record that doesn't exist |
| `CONFLICT` | Duplicate unit number, user email, or owner/resident link |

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

```
users ──(0..1)── people ──< unit_owners    >── units
                        └─< unit_residents >──┘
announcements            documents
```

| Table | Key columns |
|---|---|
| `users` | `email` (unique), `name`, `is_admin` (default false), `person_id` (optional, unique link to a person) |
| `people` | `name`, `email`, `phone`, `photo_url` |
| `units` | `number` (unique, e.g. "101"), `floor` |
| `unit_owners` | `unit_id`, `person_id`, `owner_since`; one row per (unit, person) |
| `unit_residents` | `unit_id`, `person_id`, `resident_since`; one row per (unit, person) |
| `announcements` | `date`, `title`, `body` |
| `documents` | `folder`, `kind` (`FILE` / `LINK`), `title`, `description`, `url`, `sort_order` |

Every table has a UUID `id`, `created_at` and `updated_at`. A resident's `isOwner` field in GraphQL is worked out from `unit_owners`; it isn't stored.

## 9. Authentication

Authentication lives in its own module, [`src/auth/`](src/auth):

- `authService.ts`: the `AuthService` interface (`authenticate(req) → user | null`) and the current `mockAuthService`, which treats every request as `MOCK_USER`:
  ```json
  { "id": "mock-user", "name": "Royal Palm Resident", "email": "resident@example.com", "isAdmin": true }
  ```
  These are the same values as the frontend's mock login. The mock user isn't a row in the `users` table.
- `middleware.ts`: runs the service on every request and stores the result in `res.locals.currentUser`, which becomes `currentUser` in the GraphQL context.
- `router.ts`: the `/auth` routes. OAuth login, callback and logout go here.

The GraphQL `me` query returns this user as a `CurrentUser { id name email isAdmin }`, and `GET /auth/me` returns `{"user": {...}}`.

**Right now nothing is protected:** `isAdmin` is reported but not checked, and every query and mutation is open. Don't expose this server publicly until OAuth is connected. To connect it, write an `AuthService` that verifies the provider's token and maps it to a `users` row, then pass it to `createApp()` in `src/server.ts`.

## 10. Changing the schema

| You changed | Run |
|---|---|
| `prisma/schema.prisma` (database) | `yarn db:push` (or `yarn db:reset` to start over): syncs the database and regenerates the Prisma client |
| `src/graphql/schema.graphql` (API) | `yarn codegen`: regenerates the resolver types in `src/graphql/generated/` |

The generated folders are git-ignored and are rebuilt on `yarn install`.

## 11. Scripts

| Script | What it does |
|---|---|
| `yarn dev` / `yarn start` | Run the server, with or without file watching |
| `yarn db:push` | Sync the database to `prisma/schema.prisma` |
| `yarn db:reset` | Drop all tables and data, then recreate them from the schema |
| `yarn db:psql` | psql on `DATABASE_URL` |
| `yarn db:studio` | Prisma Studio |
| `yarn generate` | Regenerate the Prisma client and GraphQL types |
| `yarn validate` | Type check, lint and Prettier check. Run before committing. |

## 12. Project structure

```
initial-plan/
  initial-mvp.md         MVP plan and decisions
prisma/
  schema.prisma          database models (single schema, no migrations yet)
prisma7.config.ts        Prisma CLI config (loads .env)
codegen.ts               GraphQL Code Generator config
scripts/psql.ts          `yarn db:psql`
src/
  server.ts              entry point: starts HTTP server, handles shutdown
  app.ts                 Express app: CORS, JSON, auth, /health, /auth, /graphql
  config/env.ts          reads and checks environment variables
  db/prisma.ts           Prisma client (pg driver adapter)
  auth/                  authentication module (see section 9)
  graphql/
    schema.graphql       GraphQL schema (source of truth for the API)
    schema.ts            builds the executable schema
    context.ts           per-request context type
    errors.ts            error formatting (Prisma error → GraphQL error codes)
    resolvers/           one file per area + custom Date/DateTime scalars
    generated/           resolver types (generated, git-ignored)
  generated/prisma/      Prisma client (generated, git-ignored)
```

## Deployment notes

- Set `NODE_ENV=production`, `DATABASE_URL` (the hosted Postgres) and `CORS_ORIGINS` (the site's URL).
- Run `yarn install --frozen-lockfile`, then `yarn start`.
- Before the first real data goes in, create a baseline migration from the schema and use `prisma migrate deploy` in production from then on.
- Use a managed Postgres 16 so production matches local development.
