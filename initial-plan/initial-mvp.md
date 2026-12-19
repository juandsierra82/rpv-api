# Royal Palm Villas Condominiums — API MVP (Backend)

## Context
`rpv-frontend` (Vite + React 19 + TypeScript) is the HOA website. All its content is hard-coded in `src/data/*.ts`, and login is a mock in `localStorage`. This repo, `rpv-api`, is the backend that will replace those data files with real data.

This first version sets up the foundation: the PostgreSQL database, the Prisma models, a GraphQL API with resolvers, an Express server, and a separate authentication module. It runs locally against a native Postgres; the same database engine will be used remotely once the API is deployed.

**Status (2026-12-19):** done and tested against the local database. The README's curl and psql examples and the error cases all give the expected results. The database is empty (7 tables, no rows) until the seed data is decided.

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
| Seed data | **None yet.** The user will say how the database should be seeded. Don't invent or "fix" data. |
| Authentication | A separate module (`src/auth/`) in the same app. Authorization will eventually be handled outside the app via OAuth. |
| Current user | Mocked: the auth service returns the frontend's mock user for every request. |
| API scope | Full CRUD for every model |
| Documents | Metadata + URL only. PDF storage and uploads come later. |
| Tooling | yarn 1, strict TypeScript, ESLint `strictTypeChecked`, the same Prettier settings as the frontend. `yarn validate` runs all three checks. |

## Data model
Tables use snake_case; Prisma and GraphQL use camelCase. Every table has a UUID `id`, `created_at` and `updated_at`.

| Model (table) | Fields | Notes |
|---|---|---|
| User (`users`) | `email` (unique), `name?`, `isAdmin` (default false), `personId?` (unique) | An account. Optionally linked to one person. Deleting the person unlinks the user. |
| Person (`people`) | `name`, `email?`, `phone?`, `photoUrl?` | An owner, a resident or both. One person can be linked to several units. |
| Unit (`units`) | `number` (unique, e.g. "101"), `floor` | |
| UnitOwner (`unit_owners`) | `unitId`, `personId`, `ownerSince` (date) | Link table, unique per (unit, person). Cascades when the unit or person is deleted. |
| UnitResident (`unit_residents`) | `unitId`, `personId`, `residentSince` (date) | Link table, unique per (unit, person). |
| Announcement (`announcements`) | `date` (date), `title`, `body` | |
| Document (`documents`) | `folder`, `kind` (`FILE` / `LINK`), `title`, `description?`, `url`, `sortOrder` | Folders are a plain name. `documentFolders` lists them alphabetically. |

The frontend's "Current owner" badge becomes `UnitResident.isOwner`. The API works it out from `unit_owners`; it isn't stored.

## GraphQL API
- **Custom scalars:** `Date` (`YYYY-MM-DD`, rejects impossible dates) and `DateTime` (ISO 8601).
- **Queries:** `me`, `users`/`user`, `people`/`person`, `units(floor)`/`unit(number)`, `announcements` (newest first)/`announcement`, `documents(folder)`/`document`/`documentFolders`.
- **Mutations:**
  - create/update/delete for User, Person, Unit, Announcement and Document
  - add/update/remove for unit owners and unit residents
  - updates only change the fields that are sent; `null` clears optional fields and is rejected for required ones
- **Relation fields:** resolved with Prisma's `findUnique(...).relation()`, which Prisma batches, so lists don't cause N+1 queries.
- **Errors:** known Prisma errors become GraphQL codes:
  - `NOT_FOUND`: record not found (P2025)
  - `CONFLICT`: unique violation (P2002)
  - `BAD_USER_INPUT`: missing referenced record (P2003) or malformed id (P2007/P2023)
  - in production, internal error details are hidden
- **Introspection and Apollo Sandbox:** on outside production only.

## Authentication module
- **`authService.ts`:**
  - the `AuthService` interface: `authenticate(req) → AuthUser | null`
  - `AuthUser`: `{ id, name, email, isAdmin }`
  - `mockAuthService` always returns `MOCK_USER`: `{ id: "mock-user", name: "Royal Palm Resident", email: "resident@example.com", isAdmin: true }`, the same values as the frontend's mock login
- **`middleware.ts`:** runs the service on every request and sets `res.locals.currentUser`, which becomes `currentUser` in the GraphQL context.
- **`router.ts`:** `GET /auth/me`. The OAuth login, callback and logout routes will go here.
- **`me` query:** returns the current user as `CurrentUser { id name email isAdmin }`. The mock user isn't a database row.
- **Nothing is enforced yet:** every query and mutation is open, and `isAdmin` is only reported. Don't expose the server publicly before OAuth is connected.

## Server
- **`GET /health`:** server status, plus a database check (`SELECT 1`). Returns 503 when the database is unreachable.
- **`/auth`:** the auth routes.
- **`POST /graphql`:** the GraphQL API.
- **Middleware:** CORS limited to `CORS_ORIGINS` (default: the Vite dev server, `http://localhost:5173`, with credentials), and a 1 MB JSON body limit.
- **Shutdown:** on SIGINT/SIGTERM, open requests finish, then the Prisma connection closes.
- **Config:** `.env` (git-ignored), loaded with Node's `--env-file-if-exists`, and checked at startup in `src/config/env.ts`.

## Local database workflow
1. One time, or to start over: drop and recreate the `rpv` role and database with `sudo -u postgres psql -p 5434` (exact commands in README section 2).
2. `yarn db:push` creates or updates the tables from `prisma/schema.prisma`.
3. `yarn db:reset` drops all tables and recreates them (no sudo needed).
4. To look at the data: `yarn db:psql`, `psql "postgresql://rpv:rpv_local_dev@localhost:5434/rpv"`, or `yarn db:studio`.

## File structure
```
initial-plan/initial-mvp.md   this plan
prisma/schema.prisma          database models (single schema, no migrations)
prisma7.config.ts             Prisma CLI config
codegen.ts                    GraphQL Code Generator config
scripts/psql.ts               `yarn db:psql`
src/
  server.ts  app.ts
  config/env.ts
  db/prisma.ts
  auth/       authService.ts  middleware.ts  router.ts
  graphql/    schema.graphql  schema.ts  context.ts  errors.ts
              resolvers/  index.ts  scalars.ts  users.ts  people.ts  units.ts  announcements.ts  documents.ts
              generated/  (git-ignored)
  generated/prisma/           (git-ignored)
  types/express.d.ts          res.locals.currentUser type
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
11. ⬜ Initial git commit.

## Verification
- `yarn validate`: the type check, lint and Prettier check all pass.
- `yarn dev`:
  - `/health` returns `{"status":"ok","database":"ok"}`
  - `/auth/me` and `{ me { ... } }` return the mock user
- curl:
  - create a unit, a person, an owner link and a resident link; query `units` and check `isOwner`
  - update, then delete
  - check the error codes: a duplicate unit number returns `CONFLICT`, deleting a missing id returns `NOT_FOUND`, a bad date returns `BAD_USER_INPUT`
- psql: `\dt` lists the 7 tables, and the README's example queries run.

## Not in this MVP (later)
- **Seed data:** waiting for the user's instructions.
- **OAuth:** a real `AuthService`, the login/callback/logout routes, and enforcing `isAdmin` and other roles.
- **Migrations:** switch from `db push` to `prisma migrate` once real data exists, starting with a baseline migration.
- **Other frontend data:** board members, community groups and the management company aren't modeled yet; neither is a custom folder order for documents.
- **Documents:** PDF storage and uploads (local folder, then S3/R2), and protected file serving.
- **Balances:** owner balances (the frontend's "coming soon" page).
- **Frontend:** switch `rpv-frontend` from `src/data` to this API, with a Vite proxy to `/graphql`.
- **Deployment:** hosting, managed Postgres 16, `NODE_ENV=production`, `CORS_ORIGINS`.
- **Tests:** automated tests (Vitest + Supertest).
