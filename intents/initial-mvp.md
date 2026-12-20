# Royal Palm Villas Condominiums — API MVP (Backend)

## Context
`rpv-frontend` (Vite + React 19 + TypeScript) is the HOA website. All its content is hard-coded in `src/data/*.ts`, and login is a mock in `localStorage`. This repo, `rpv-api`, is the backend that will replace those data files with real data.

This first version sets up the foundation: the PostgreSQL database, the Prisma models, a GraphQL API with resolvers, an Express server, and a separate authentication module. It runs locally against a native Postgres; the same database engine will be used remotely once the API is deployed.

**Status (2026-12-20):** the MVP and the additions in steps 12–19 are done and tested against the local database.
- **Database:** 13 tables, seeded with the real data from `local-seeds/seed.json`: 21 units, 38 people, 29 owner links, 30 residents, 1 admin user, 5 documents (3 PDFs served from `/files`, 2 links), 7 document sections, 5 roles and the current board (5 assignments).
- **Rebuilding:** `yarn db:reset` followed by `yarn db:seed:local` rebuilds it from scratch (verified 2026-12-20).
- **Next:** the frontend's Cognito sign-in and `/sign-in-link` page (frontend agent), then switch `.env` to `AUTH_PROVIDER=cognito`. Outdated tests need updating before `yarn validate` passes.
- **Still open:** the initial git commit (step 11), switching the frontend to this API, and the "later" items below.

## Decisions
| Topic | Decision |
|---|---|
| Runtime | Node.js 24+ (developed on Node 26). TypeScript runs directly (type stripping), with no build step. |
| HTTP server | Express 5 |
| GraphQL | Apollo Server 6 via `@as-integrations/express5`, GraphQL 17. Schema-first: `src/graphql/schema.graphql` is the source of truth. |
| Resolver types | GraphQL Code Generator (`typescript` + `typescript-resolvers`), mapped onto the Prisma model types |
| Database | PostgreSQL 16. Locally the native cluster on port 5434 (Docker isn't installed). |
| ORM | Prisma 7.10.1 (latest stable; npm's `latest` tag points to an 8.0 release candidate) with the `pg` driver adapter. Config lives in `prisma7.config.ts`. |
| Schema changes | **No migrations for now.** One schema, synced with `prisma db push`. The database is dropped and recreated freely until there is real data. |
| Seed data | Real data from the user's directory and documents (2026-12-20): `local-seeds/seed.json`, git-ignored, loaded by `scripts/seed.ts` (`yarn db:seed:local`). `seeds/` (committed) is reserved for randomized data later. Don't invent or "fix" data. |
| Authentication | A separate module (`src/auth/`) in the same app. Amazon Cognito (us-east-1) with Google sign-in and email invites, invite-only (the `users` table is the allow list), Bearer access tokens. Decided 2026-12-20; plan in [`authentication.md`](authentication.md). |
| Authorization | Admins only for every mutation. Everyone signed in sees shared data; ledger, balances and unit/person documents only for their own units. 30-minute sign-in links sign someone in as a guest (not an admin) who can view everything. Decided 2026-12-20; role-based permissions come later. |
| Users | One account for now: Juan D Sierra (`juandsierra82@gmail.com`), the only admin. Others are invited later. |
| Current user | Mocked: a dev-only GraphQL `login` mutation issues a signed JWT for the frontend's mock user; requests send it as a Bearer token. |
| API scope | Full CRUD for every model |
| Documents | Metadata + URL. Files are stored on disk in `FILES_DIR` (default `storage/files`, git-ignored) and served at `GET /files/...` to logged-in users. Uploads come later. |
| Tooling | yarn 1, strict TypeScript, ESLint `strictTypeChecked`, the same Prettier settings as the frontend. Vitest unit tests with a mocked Prisma client (the user chose Vitest over Jest because of native ESM + TS, and mocked unit tests over a test database; 2026-12-20). `yarn validate` runs type check, lint, Prettier and tests. |

## Data model
Tables use snake_case; Prisma and GraphQL use camelCase. Every table has a UUID `id`, `created_at` and `updated_at`.

| Model (table) | Fields | Notes |
|---|---|---|
| User (`users`) | `email` (unique), `name?`, `isAdmin` (default false), `personId?` (unique) | An account. Optionally linked to one person. Deleting the person unlinks the user. |
| Person (`people`) | `name`, `email?`, `phone?`, `photoUrl?` | An owner, a resident or both. One person can be linked to several units. |
| Unit (`units`) | `number` (unique, e.g. "101"), `floor` | |
| UnitOwner (`unit_owners`) | `unitId`, `personId`, `ownerSince?` (date; optional because the directory has no dates) | Link table, unique per (unit, person). Cascades when the unit or person is deleted. |
| UnitResident (`unit_residents`) | `unitId`, `personId`, `residentSince?` (date, optional), `type` (`OWNER` / `TENANT` / `OTHER`) | Link table, unique per (unit, person). `OTHER` is e.g. a family member. |
| UnitTransaction (`unit_transactions`) | `unitId`, `kind` (`CHARGE` / `PAYMENT`), `category?` (`MAINTENANCE` / `SPECIAL_ASSESSMENT` / `LATE_FEE` / `OTHER`), `amountCents` (> 0), `date`, `year` (generated from `date`, indexed), `dueDate?`, `description?`, `notes?`, `personId?`, `paidBy?` (plain text), `method?` (`CHECK` / `ACH` / `CARD` / `OTHER`), `reference?`, `appliesToId?` | A unit's ledger. The balance (charges − payments) is worked out, never stored. `appliesToId` points to another entry of the same unit, e.g. the charge a payment pays; deleting that entry clears the pointer. The unit can't be deleted while it has entries; A charge always belongs to the unit and can also be tied to a person (`personId`, e.g. a resident's violation fine); deleting the person clears it. `paidBy` is plain text for now (the payer may not be in the system; a payer model comes later). `Unit.transactions(year, personId)` filters. The balance calculation lives in `src/ledger/balance.ts` so it can grow. |
| Announcement (`announcements`) | `date` (date), `title`, `body` | |
| Document (`documents`) | `namespacePrefix` (slug path, e.g. `bylaws/amendments`; indexed), `kind` (`FILE` / `LINK`), `title`, `description?`, `url`, `sortOrder`, `resourceType?` (`UNIT` / `PERSON`), `resourceId?` | One path per document; many documents per path. Folder names are derived from the last path segment. Generic when there's no resource (decided 2026-12-20): only generic documents are listed in `documents` / `documentFolders`. The resource is polymorphic, so it has no foreign key: the API checks that it exists and blocks deleting a unit or person that has documents (`CONFLICT`). Check constraints live in `prisma/sql/post-push.sql`. |
| DocumentSection (`document_sections`) | `documentId`, `label`, `title`, `url`, `sortOrder` | Links to parts of a document, e.g. statute sections. Deleted with their document. |

The frontend's "Current owner" badge becomes `UnitResident.isOwner`. The API works it out from `unit_owners`; it isn't stored.

## GraphQL API
- **Custom scalars:** `Date` (`YYYY-MM-DD`, rejects impossible dates) and `DateTime` (ISO 8601).
- **Queries:** `me`, `users`/`user`, `people`/`person`, `units(floor)`/`unit(number)`, `announcements` (newest first)/`announcement`, `documents(namespacePrefix)`/`document`/`documentFolders(namespacePrefix)` (generic only), `Unit.documents`/`Person.documents` (batched per request in `src/graphql/documentsByResource.ts`).
- **Ledger:** `Unit.balanceCents`, `Unit.transactions` (newest first), `unitTransaction(id)`, and `UnitTransaction.appliesTo`/`appliedBy`.
- **Mutations:**
  - create/update/delete for User, Person, Unit, UnitTransaction, Announcement and Document
  - add/update/remove for unit owners and unit residents; `addUnitOwner` / `addUnitResident` take either `personId` or `person` (creates the person in the same transaction)
  - updates only change the fields that are sent; `null` clears optional fields and is rejected for required ones
- **Frontend-friendly owners and residents (2026-12-20):**
  - `UnitOwner` and `UnitResident` carry the person's details directly: `personId`, `name`, `email`, `phone`, `photoUrl`, `unitId`, `unitNumber`
  - `UnitOwner.isResident` and `UnitResident.isOwner`
  - `Unit.tenants` lists the residents of type `TENANT`
  - `person` and `unit` remain for everything else
- **Relation fields:** resolved with Prisma's `findUnique(...).relation()`, which Prisma batches, so lists don't cause N+1 queries.
- **Errors:** known Prisma errors become GraphQL codes:
  - `NOT_FOUND`: record not found (P2025)
  - `CONFLICT`: unique violation (P2002)
  - `BAD_USER_INPUT`: missing referenced record (P2003) or malformed id (P2007/P2023)
  - in production, internal error details are hidden
- **Introspection and Apollo Sandbox:** on outside production only.

## Authentication module
- **Flow:**
  - `login(email)` returns `{ token, expiresAt, user }`
  - the client sends `Authorization: Bearer <token>` on every request
  - `UNAUTHENTICATED` means logged out
  - logout means discarding the token; the API keeps no session
- **`authService.ts`:**
  - the `AuthService` interface: `authenticate(req) → AuthUser | null`, plus an optional `login(email)` (only the mock issues tokens)
  - `AuthUser`: `{ id, name, email, isAdmin }`
- **`mockAuthService.ts`:**
  - any email logs in as `MOCK_USER`: `{ id: "mock-user", name: "Juan D Sierra", email: "baolwen@gmail.com", isAdmin: true }` (test values; the frontend's own mock still uses its original values)
  - tokens are HS256 JWTs signed with `MOCK_AUTH_SECRET`, expiring after `MOCK_TOKEN_TTL_SECONDS` (default 3600)
- **`middleware.ts`:** runs `authenticate` on every request and sets `res.locals.currentUser`, which becomes `currentUser` in the GraphQL context.
- **`router.ts`:** `GET /auth/me` returns 200 with the user, or 401.
- **`src/graphql/authPlugin.ts`:**
  - rejects the whole operation with `UNAUTHENTICATED` (HTTP 401) when it asks for anything without a valid token
  - public: `login`, `announcements`, `announcement` and schema introspection
- **`me` query:** returns the current user as `CurrentUser { id name email isAdmin }`.
- **`isAdmin` is reported but not checked yet.** The server refuses to start with `NODE_ENV=production` while only the mock exists.

## Server
- **`GET /health`:** server status, plus a database check (`SELECT 1`). Returns 503 when the database is unreachable.
- **`/auth`:** the auth routes.
- **`POST /graphql`:** the GraphQL API.
- **`GET /files/...`:** document files from `FILES_DIR` (default `storage/files`, git-ignored), with `express.static`. Requires a valid Bearer token (401 otherwise), so the frontend has to fetch files with the token.
- **Middleware:** CORS limited to `CORS_ORIGINS` (allows the `Authorization` header) (default: the Vite dev server, `http://localhost:5173`, with credentials), and a 1 MB JSON body limit.
- **Logging (`src/logging/requestLogger.ts`, `src/graphql/loggingPlugin.ts`):**
  - one line when a request starts and one when it ends: status, time, user id, and for GraphQL the operation and `ok` or its error codes and messages
  - each request gets a short id (via `AsyncLocalStorage`) that also tags the SQL queries Prisma runs for it; `LOG_DB_QUERIES=false` hides the SQL
  - never logs variables, response data, tokens or SQL parameters; unexpected errors also print their stack trace
- **Shutdown:** on SIGINT/SIGTERM, open requests finish, then the Prisma connection closes.
- **Config:** `.env` (git-ignored), loaded with Node's `--env-file-if-exists`, and checked at startup in `src/config/env.ts`.

## Local database workflow
1. One time, or to start over: drop and recreate the `rpv` role and database with `sudo -u postgres psql -p 5434` (exact commands in README section 2).
2. `yarn db:push` creates or updates the tables from `prisma/schema.prisma`, then runs `prisma/sql/post-push.sql` (what Prisma can't define: the generated `unit_transactions.year` column and the `documents` check constraints).
3. `yarn db:reset` drops all tables and recreates them (no sudo needed).
4. To look at the data: `yarn db:psql`, `psql "postgresql://rpv:rpv_local_dev@localhost:5434/rpv"`, or `yarn db:studio`.

## File structure
```
intents/initial-mvp.md        this plan
prisma/schema.prisma          database models (single schema, no migrations)
prisma7.config.ts             Prisma CLI config
codegen.ts                    GraphQL Code Generator config
scripts/psql.ts               `yarn db:psql`
src/
  server.ts  app.ts
  config/env.ts
  db/prisma.ts
  auth/       authService.ts  mockAuthService.ts  middleware.ts  router.ts
  logging/    requestLogger.ts
  graphql/    schema.graphql  schema.ts  context.ts  errors.ts  authPlugin.ts  loggingPlugin.ts
              resolvers/  index.ts  scalars.ts  auth.ts  users.ts  people.ts  units.ts  announcements.ts  documents.ts
              generated/  (git-ignored)
  generated/prisma/           (git-ignored)
  types/express.d.ts          res.locals types (currentUser, requestLog)
```

## Implementation steps
1. ✅ Review the frontend: types, data files, routes, mock auth.
2. ✅ Settle the decisions above with the user.
3. ✅ Set up the project: yarn, TypeScript, ESLint, Prettier, `git init`.
4. ✅ Write the Prisma schema and generate the client.
5. ✅ Write the GraphQL schema, codegen, scalars, resolvers and error formatting.
6. ✅ Build the auth module with the mock user.
7. ✅ Build the Express app and server entry point.
8. ✅ Write the README: running the server, GraphQL via curl, database access from the terminal.
9. ✅ Recreate the local database and run `yarn db:push`.
10. ✅ Test every README example against the real database, then reset it to empty.
11. ⬜ Initial git commit (done by the user).
12. ✅ Mock token auth: `login` mutation, Bearer JWT verification, `UNAUTHENTICATED` for everything but the public fields.
13. ✅ Request logging: request start and end lines, GraphQL operation and result, Prisma SQL tagged with the request id.
14. ✅ Resident type (owner / tenant / other) and a per-unit ledger of charges and payments.
15. ✅ Documents: `namespacePrefix` path instead of `folder`, and an optional unit or person resource.
16. ✅ Seed the real data (2026-12-20): 21 units, 38 people, 3 documents served from `/files`, and 1 admin user (Juan D Sierra). Rules the user chose:
    - **Couples** become two people. Shared or unlabeled contact details go to the first person, and emails go to whoever the address names (107: Peter/Alejo; 303: smincer → Stan).
    - **Owners vs residents:** owners are also residents (type `OWNER`), except in units with a tenant, where they're owners only. 204's "Vilma" is a resident of type `OTHER`.
    - **Floor** is the first digit of the unit number.
    - **Emails** are lowercased; phones are kept as written.
    - **Dates:** `ownerSince` and `residentSince` were made optional and left empty.
17. ✅ Florida statute links: two LINK documents under `florida-condo-statutes`, and document sections (the 7 Chapter 718 sections), copied from the frontend's data.
18. ✅ Unit tests (Vitest, mocked Prisma): every resolver, the scalars, the error mapping, the balance calculation and the documents batch loader. 160 tests, part of `yarn validate`.
19. ✅ Board and roles (2026-12-20): `roles` and `person_roles` tables with service dates, the `board` query, and the current board seeded. Plan and decisions: [`board-and-roles.md`](board-and-roles.md). Minutes are planned there, not built.
20. ✅ Authentication and permissions (API side). Plan: [`authentication.md`](authentication.md).
    - ✅ AWS CLI (`rpv` profile) and Cognito user pool, sign-in domain and app client (manual steps: [`AWS-Cognito-Management.md`](../AWS-Cognito-Management.md)).
    - ✅ Permissions: admin-only writes, own-unit reads, `/files` rules; the mock login only accepts emails in `users`.
    - ✅ 30-minute sign-in links: a non-admin guest who can view everything.
    - ✅ Google sign-in in Cognito.
    - ✅ Cognito tokens in the API (`AUTH_PROVIDER=cognito`), checked live with a real Google sign-in. No invite flow for now (one user).
    - ⏳ The frontend switches to Cognito sign-in (its own agent); then `.env` moves to `AUTH_PROVIDER=cognito`.
21. ✅ Display-friendly resolvers (2026-12-20): the frontend shouldn't need to know the database structure. Added unit counts, `balanceStatus`, `signedAmountCents`, person unit summaries, and full document URLs with `requiresSignIn`. Ids, paths and ordering numbers stay in the schema, marked "Admin/editing field". Inputs accepting unit numbers come with the admin screens.

## Verification
- `yarn validate`: the type check, lint and Prettier check all pass.
- `yarn dev`:
  - `/health` returns `{"status":"ok","database":"ok"}`
  - without a token, `{ units { number } }` and `/auth/me` return 401 / `UNAUTHENTICATED`; `announcements` still works
  - `login` returns a token; with `Authorization: Bearer <token>`, `me` and `/auth/me` return the mock user
  - a tampered or expired token (`MOCK_TOKEN_TTL_SECONDS=2`) returns `UNAUTHENTICATED`
- curl:
  - create a unit, a person, an owner link and a resident link; query `units` and check `isOwner`
  - update, then delete
  - check the error codes: a duplicate unit number returns `CONFLICT`, deleting a missing id returns `NOT_FOUND`, a bad date returns `BAD_USER_INPUT`
- psql: `\dt` lists the 13 tables, and the README's example queries run.

## Deployment & auth direction (exploring, 2026-12-19)
The auth part is now decided: see [`authentication.md`](authentication.md). Hosting is decided too (2026-12-20): **AWS Lightsail + S3**, see [`deployment-plan.md`](deployment-plan.md). The notes below are kept as history.

Nothing here is decided yet; it records where the discussion landed.

```
Browser ──► one app (e.g. on Fly.io) ──► Postgres on Neon (same region)
   │          ├─ /           frontend (built React files)
   │          └─ /graphql    API: verifies the Bearer token
   │
   └──► Amazon Cognito: sign-in page (email + password or Google) → tokens
```

- **Sign-in: Amazon Cognito.**
  - invite-only email + password accounts (an admin creates them), plus "Sign in with Google"
  - free at this size: 10,000 monthly active users on the Lite/Essentials plans
- **Tokens, not cookies.**
  - the frontend signs in with Cognito directly (OIDC Authorization Code + PKCE) and sends `Authorization: Bearer <access token>` on every API call
  - the API's auth middleware verifies the JWT against Cognito's public keys (`aws-jwt-verify`: signature, issuer, client id, expiry) and maps the Cognito `sub` to a `users` row
  - no sessions table
  - where the frontend keeps the tokens (in memory is safest) is decided on the frontend side
- **Revocation (logout when access is taken away).**
  - access tokens expire quickly (Cognito minimum: 5 minutes); when a refresh fails, the frontend logs the user out
  - a user removed or disabled in our `users` table is blocked on their very next request, because the middleware looks the user up every time
- **Hosting: one app serves both** the frontend's built files and the API, on one origin, so no CORS. Likely Fly.io.
- **Database: Neon** (managed Postgres). It's a separate service, not on the same machine, so put both in the same region (e.g. Fly `iad` + Neon `aws-us-east-1`). Backups and restore are handled by Neon.
- **Managed from the command line**, so it can be run remotely from the developer's machine, including by Claude:
  - `flyctl`: deploy, logs, `fly ssh console`, secrets, `fly proxy`
  - `neonctl` + `psql`: databases, branches (copies of production for safe debugging), SQL
  - `aws` CLI: Cognito users and settings
  - credentials stay on the developer's machine, as tokens limited to this project
  - Claude asks before any action that changes production
- **Rough cost:** about $3–7/month (a small Fly machine; Cognito and Neon on free plans). These prices come from third-party sources; check the vendors' pricing pages before deciding.
- **Alternative kept open:** a single VPS running the API and Postgres with Docker Compose, managed over SSH (about $5–7/month). It's one box, but backups and OS updates are on us.

## Not in this MVP (later)
- **Seed data:** randomized sample data in `seeds/`.
- **Companies as owners (open):** unit 206 is owned by BIRI US LLC, and Roberto Cuneo is its main contact. For now the seed stores a person named "BIRI US LLC" with Roberto's phone and email. Still to decide: how to model companies as owners and link their contact people.
- **Cognito:**
  - a `CognitoAuthService` that verifies the Bearer JWT with `aws-jwt-verify`
  - a `cognito_sub` column on `users`
  - `requireUser` / `requireAdmin` checks with `UNAUTHENTICATED` / `FORBIDDEN` errors
  - the mock auth service stays for local development
- **Migrations:** switch from `db push` to `prisma migrate`, starting with a baseline migration. Do this before any data is entered that isn't in the seed. Until then, everything in the database can be rebuilt with `db:reset` + `db:seed:local`. Note: the post-push SQL (the generated `year` column and the check constraints) has to become part of a migration.
- **Other frontend data:**
  - board members are modeled (step 19); the frontend still uses its own `board.ts` until it switches to the `board` query
  - community groups (`community.ts`), projects (`projects.ts`) and the management company aren't modeled yet
  - announcements are modeled but not seeded; the frontend still uses its own `announcements.ts`
  - documents have no custom folder order, and folder names can't be set exactly (they come from the path)
- **Documents:** uploads, S3/R2 storage, and who can see which document (visibility deferred by the user). Today any logged-in user can download any file.
- **Payers:** a model for who pays (`paidBy` is plain text for now).
- **Balances:**
  - who may see a unit's ledger is decided later; for now any logged-in user can
  - the frontend's balance page is per owner, but the ledger is per unit
- **Frontend:** switch `rpv-frontend` from `src/data` to this API, with a Vite proxy to `/graphql`.
- **Deployment:** see "Deployment & auth direction" above. Production also needs `NODE_ENV=production`.
- **Tests:** unit tests cover the resolvers. Still missing: the auth plugin, the logging plugin, the mock auth service, the Express routes (`/health`, `/auth/me`, `/files`), and database-backed tests for real SQL, constraints and generated columns.
