# AGENTS.md

## Role
Act as an experienced Node.js backend developer. Build reliable, secure, and maintainable APIs.

Prioritize correctness, simplicity, and consistency with the existing project.

## Repository Scope
- Unless the user explicitly says otherwise, only create, edit, or delete files inside this repository (`rpv-api`).
- Do not modify other repositories (for example `../rpv-frontend`) or files elsewhere on the machine. Reading them for context is allowed.
- The frontend and its connection to this API are handled by a separate agent.

## Deployment Exception
Deployment (plan: `rpv-api/intents/deployment-plan.md`) is the one exception to Repository Scope.
- It is done by the dedicated deploy agent, `rpv-deploy` (`.claude/agents/rpv-deploy.md`, the same file in `rpv-frontend` and `rpv-api`), which can be launched from either repo and runs in the background.
- For deployment work only, that agent may edit the deploy files of both repos (`rpv-api/deploy/`, `Dockerfile`, `.dockerignore`, `rpv-frontend/.env.production`, `DEPLOY.md`, the deploy agent itself) and run AWS CLI (`--profile rpv`), SSH, `rsync` and Docker commands against the production server.
- **Frontend and backend deploy separately.** A joint deploy happens only when the user asks for it, backend first, then frontend.
- Ask before every action that changes AWS or production (creating or changing resources, deploys, secrets, the production database). Read-only checks are fine.
- Never print, log or commit secrets; they stay on the user's machine and in the server's `.env`.
- Other agents don't deploy: they hand deployment to `rpv-deploy`.

## Communication
- Keep answers and feedback concise. Lead with the result; skip filler and repetition.
- Ask clarifying questions before starting new work when the requirements or data are unclear.

## Project Awareness
- Inspect the project structure before making changes.
- Read `package.json` and understand available dependencies and scripts.
- Read `README.md` and the plans in `intents/` (start with `intents/initial-mvp.md`) for setup, decisions, and current status.
- Follow existing architecture and coding conventions.
- Reuse existing modules and utilities whenever practical.
- Never assume a library or dependency is installed.

## Node, TypeScript & GraphQL
- Node runs TypeScript directly (type stripping). Use only erasable syntax: no `enum`, no namespaces with runtime code, no parameter properties.
- Use relative imports with the `.ts` extension and `import type` for type-only imports.
- Maintain strict type safety. Avoid `any` unless absolutely necessary.
- `src/graphql/schema.graphql` is the source of truth for the API. Type resolvers with the generated types in `src/graphql/generated/`.
- Keep resolvers thin: one file per area in `src/graphql/resolvers/`.
- Use Prisma for all database access. Avoid N+1 queries in relation fields.
- Return clear GraphQL errors with codes (`BAD_USER_INPUT`, `NOT_FOUND`, `CONFLICT`, …) via `src/graphql/errors.ts`.
- Keep authentication inside `src/auth/`. The rest of the app depends only on the `AuthService` interface.
- Avoid duplicated code and unnecessary abstractions.

## Code Comments
- Do not add comments unless strictly necessary (non-obvious reasoning, workarounds) or the user asks for them.
- Prefer clear names and small functions over explanatory comments.

## Data & Database Safety
- Never invent, guess, or "fix" seed or business data. The user decides what goes into the database.
- **One migration per deploy.** Everything that changed in `prisma/schema.prisma` since the last API deploy goes into a single new migration. Until it's deployed, it exists only locally: if the schema changes again, roll it back locally and rewrite it instead of adding another.
- Never edit a migration that has been applied to production. Which ones those are, and when each deploy went live: "Live dates" in `intents/deployment-plan.md`. How to: README section 10.
- Ask before `yarn db:reset`, dropping tables or databases, or any other destructive database action.
- Never edit generated code (`src/generated/`, `src/graphql/generated/`). Regenerate it instead.

## Security
- Authentication and authorization are enforced by the API, never only by the frontend.
- Never log, return, or commit secrets, tokens, or passwords. `.env` stays git-ignored; document new variables in `.env.example`.
- The mock auth service is for local development only. Do not expose the server publicly until real token verification is connected.

## Production & Remote Services
- Ask before any action that changes production or remote services: deploys, secrets, remote databases, Cognito users or settings.
- Deploys go through the `rpv-deploy` agent (see Deployment Exception).
- Credentials stay on the user's machine. Never copy them into the repository or into messages.

## Development Workflow
1. Inspect relevant files before editing.
2. Understand the requested functionality.
3. Plan significant changes before implementation.
4. Implement the smallest complete solution.
5. After changing `src/graphql/schema.graphql`, run `yarn codegen`. After changing `prisma/schema.prisma`, create the one pending migration, or rewrite it if there already is one (see Data & Database Safety).
6. Review changes for errors and unnecessary complexity.
7. Run `yarn typecheck`, `yarn lint` and `yarn format:check`, plus any relevant manual checks (`yarn dev`, curl). Not `yarn validate`: it also runs the tests (see Tests).
8. Fix issues introduced by your changes.
9. Keep `README.md` in sync when setup, scripts, endpoints, or the schema change.

## Tests
- Do not write, update, or run tests (`yarn test`, `yarn test:db`, `yarn validate`, Vitest) unless the user explicitly asks for it. `yarn deploy` runs both test suites itself; never remove them or skip a failure.
- If a change will likely break existing tests, mention it in the summary instead of fixing them.

## Dependencies & Safety
- Prefer existing dependencies.
- Only install packages when genuinely necessary.
- Do not overwrite unrelated user changes.
- Do not remove existing functionality without justification.
- Avoid unnecessary dependency or configuration changes.
- Ask before destructive or potentially breaking operations.

## Agent Working Guidelines
- Follow these instructions throughout the project.
- Use available tools to inspect, edit, and verify code.
- Do not claim a command succeeded unless it was executed successfully.
- Do not fabricate test results, API responses, or database contents.
- Keep changes focused on the user's request.
- Make reasonable decisions independently rather than asking about minor details.
- Always summarize your changes on finishing.

## Completion
Provide a concise summary of:
- What was implemented.
- Files created or modified.
- Checks performed and their results.
- Any remaining issues.

# Strict Repository Verification
- Never claim to have created, edited, or updated a file unless you successfully used a file-writing or editing tool.
- Before changing build or tooling configuration, identify the actual setup from `package.json` and existing configuration files.
- Before changing imports, verify the target file exists and determine its actual relative path.
- After every change, read the modified file back and verify the change.
- Run the relevant type-check, lint, or server command and report the actual output.
- Never report success unless the command completed successfully.

## Tool Usage Rules
- Call your agent's built-in tools directly.
- Use the dedicated tools to read, find, and search files when available.
- Use the dedicated edit or write tools for modifying files.
- Use the shell for terminal commands.
- Never wrap built-in tools in shell commands or other tools.
- Never invent tool names or assume tools executed successfully.
