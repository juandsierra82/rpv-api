# Deployment: AWS Lightsail + S3

**Status (2026-12-20):** step 0 done (agent rules + `rpv-deploy` agent in both repos). Step 1 done (inline IAM policy for users under `/rpv/` added to PowerUserAccess). Step 2.1: the user chose **royalpalmvillas.org** (royalpalmvillas.com, rpv.org and rpv.io are taken); Route 53 shows it registered, with auto-renew on. Step 2.2 done: Lightsail `rpv-prod` (bundle `micro_3_0`, Ubuntu 24.04, us-east-1a, dual-stack), static IP **34.232.111.171** (`rpv-prod-ip`), key pair `rpv-prod-key` (private key only in `~/.ssh/rpv-prod.pem` on the user's machine, host `rpv` in `~/.ssh/config`), firewall 80/443 open to all (IPv4 and IPv6), 22 only from the user's IP, automatic daily snapshots at 08:00 UTC (3 AM Miami). Step 2.3 done: Route 53 A records `royalpalmvillas.org` and `www.royalpalmvillas.org` → 34.232.111.171 (TTL 300, no AAAA because only the IPv4 address is static), resolving publicly. Step 2.5 done: packages upgraded (no reboot needed), Docker Engine 29.10.2 + Compose v5.8.1 from Docker's apt repository (log driver `local`, 10 MB x 3), `unattended-upgrades` on with automatic reboot at 09:00 UTC (4 AM Miami, after the snapshot), a 1 GB swapfile (swappiness 10), and `/srv/rpv/{frontend/releases,api}` owned by `ubuntu`. No separate `deploy` user: the `ubuntu` login (in the `docker` group) owns `/srv/rpv`, the user's decision. Billing: AWS budget `rpv-monthly`, $17/month (cost, all charges incl. tax and the domain), email alerts to the user's email at 80% and 100% actual and 100% forecast; the two older console budgets ("My Monthly Cost Budget", "My Zero-Spend Budget") were deleted, so `rpv-monthly` is the only budget. Step 2.4 done: private bucket **royalpalmvillas-org** (us-east-1, tagged Project=rpv) with all four public-access blocks on, object ownership BucketOwnerEnforced (no ACLs), default encryption SSE-S3, versioning on, a bucket policy that only denies non-HTTPS requests, and lifecycle rules (`backups/` expire after 30 days and their old versions after 1 day; old versions under `files/` kept 90 days; incomplete uploads aborted after 7 days; expired delete markers removed). IAM user `/rpv/rpv-api-files` with inline policy `rpv-bucket-access`, limited to this bucket: list `files/` and `backups/`, read both, write `backups/`, write and delete `files/` (no delete on `backups/`, which only expire). Its access key exists only in `/srv/rpv/api/.env.s3` on the server (mode 600, owner `ubuntu`). The 3 PDFs from `storage/files` are uploaded under `files/` (same paths, e.g. `files/bylaws/rpv-rules-and-regulations.pdf`). **Live since 2026-12-20 (steps 3–6 done).** Server checks passed (Docker build, Caddyfile, compose, `0_init` on an empty database); the Dockerfile was fixed to install Yarn 1 with npm, because Node 26 images ship without yarn (commit 95dcdd4). `yarn deploy setup` created `/srv/rpv/api/.env` (mode 600, both secrets generated on the server), `/etc/cron.d/rpv-backup` (07:30 UTC) and pulled `amazon/aws-cli`. Live API release **95dcdd493212** (`0_init` applied; Let's Encrypt certificate; http→https and www→apex redirects; port 5432 closed from outside; `/files/*` without a token → 401). Production data is a copy of the user's local database (`pg_dump --data-only`, without `_prisma_migrations` and `sign_in_links`), matching counts: units 21, people 38, unit_owners 29, unit_residents 30, unit_transactions 0, roles 5, person_roles 7, documents 5, document_sections 7, announcements 0, users 1, user_identities 1. Document URLs stay relative (`/files/...`), so the same rows work locally and in production, both reading the bucket (`FILES_STORAGE=s3`). First backup: `s3://royalpalmvillas-org/backups/rpv-20261220-214832.dump`. Cognito app client: added `https://royalpalmvillas.org/auth/callback` and `https://royalpalmvillas.org/` (nothing else changed). Live frontend release **20261220-214942-fa7a3ac**. **Multi-use sign-in links deployed (2026-12-20):** `0_init` was edited (`sign_in_links.max_uses INTEGER NOT NULL DEFAULT 1`, `use_count INTEGER NOT NULL DEFAULT 0`), so with the user's approval the production database was rebuilt rather than migrated: fresh backup `s3://royalpalmvillas-org/backups/rpv-20261220-215709.dump`, `pg_dump --data-only` (without `_prisma_migrations`), `DROP SCHEMA public CASCADE`, deploy of API release **8b2606520c61** (`migrate deploy` applied the updated `0_init`), then `pg_restore --data-only --disable-triggers --single-transaction`; counts identical before and after (units 21, people 38, unit_owners 29, unit_residents 30, unit_transactions 0, roles 5, person_roles 7, documents 5, document_sections 7, announcements 0, users 1, user_identities 1, sign_in_links 0); the generated `unit_transactions.year` and both `documents` check constraints are present. Live frontend release **20261220-220327-804a62b**. Checks: `/health` ok/ok, site 200, the admin sign-in link form text is in the served bundle, `createSignInLink(input:{maxUses:2})` without a token → UNAUTHENTICATED (argument accepted), `/files/*` without a token → 401. Still to verify in a browser: Google sign-in, opening a PDF, a sign-in link, logout. The user confirmed the production database is managed from the local machine through the SSH tunnel (`ssh -L 5433:127.0.0.1:5432 rpv`). Decided by the user: Lightsail + S3, a domain bought in AWS, and a dedicated deploy agent. Replaces the open "Deployment & auth direction" notes in [`initial-mvp.md`](initial-mvp.md). Sign-in is covered in [`authentication.md`](authentication.md).

## Context
The website (rpv-frontend) and the API (this repo) run only locally. Sign-in already uses Amazon Cognito (us-east-1).

The user compared two options:
- **Fly.io + Neon:** about $0–10 a month, with the least upkeep.
- **One AWS Lightsail server:** about $8–9 a month, everything on AWS with one bill, but OS updates and backups are on us.

The user chose **Lightsail + S3**, with a **domain registered in AWS**. A **dedicated deploy agent**, which can be started from either repo, runs deployments. **Frontend and backend deploy separately**, and together only when the user asks.

**Outcome:** `https://<domain>` serves the site and the API from one server, with HTTPS, Cognito sign-in, PDFs in S3, nightly backups, and repeatable deploys.

## Architecture: one address, so no CORS
```
Browser ──HTTPS──► Lightsail (Ubuntu 24.04, $7: 1 GB, 2 vCPU, 40 GB, static IP, us-east-1)
                    └─ Docker Compose
                       ├─ caddy  :80/:443  automatic HTTPS (Let's Encrypt)
                       │    /                         → frontend files (/srv/rpv/frontend/current); unknown paths serve index.html (the frontend handles routing)
                       │    /graphql /files/* /health → api:4000
                       ├─ api    this repo's image (NODE_ENV=production, AUTH_PROVIDER=cognito)
                       ├─ db     postgres:16 on a volume, bound to 127.0.0.1 only (never public)
                       └─ backup nightly pg_dump → S3 (kept 30 days)
S3 bucket (private): files/ (document PDFs, served through the API after the token check), backups/
Cognito (existing): add https://<domain>/auth/callback and https://<domain>/
Route 53: domain registration + DNS A record → the static IP
```
- **Firewall:** ports 80 and 443 are open; 22 (SSH) only from the user's IP. The SSH key stays on the user's machine, used as host `rpv` in `~/.ssh/config`.
- **S3 access keys:** Lightsail can't attach IAM roles to a server, so the API and the backup job use an **IAM user limited to the one bucket**. Its keys live only in the server's `.env`, readable only by its owner (mode 600).
- **Editing the database:** through an **SSH tunnel**: `ssh -L 5433:127.0.0.1:5432 rpv`, then `psql` or Prisma against `localhost:5433`. No extra API is needed. Production changes need the user's approval.
- **Cost:** about $7 for the server, $1–2 for snapshots, cents for S3, plus the domain at $16 a year (.org, registration and renewal) and $0.50 a month for its Route 53 hosted zone.
  - Prices were checked 2026-12-20 on the vendors' pages: Lightsail $5 (0.5 GB) / $7 (1 GB) / $12 (2 GB) with IPv4, snapshots $0.05/GB-month, and S3's first 100 GB of outbound data each month free.

## The user's part in the AWS console
Most of the work runs from the command line (`aws --profile rpv`, SSH). Three things need the console, because they involve account permissions, personal contact details or billing. Claude walks through each one.

1. **Give the `rpv` profile more permissions** (IAM Identity Center → Permission sets → the set used by `rpv`). Today it allows Cognito and CloudWatch Logs read. Add:
   - Lightsail
   - Route 53 and Route 53 Domains
   - S3
   - IAM, only to create the bucket user and its policy

   This needs the account's admin sign-in, so the user does it.
2. **Register the domain** (Route 53 → Registered domains → Register). Claude first checks which names are free and their prices. The user then completes the purchase:
   - The registrar requires the owner's name, address, phone and email.
   - Turn on privacy protection (hides those details from public lookup) and auto-renew.
   - The charge goes on the AWS account's card.
3. **Budget alert (recommended):** Billing → Budgets, a monthly budget of about $15 that emails the user at 80%. Then a mistake can't run up a bill unnoticed.

Everything else, Claude runs with `--profile rpv`. Read-only commands run freely; Claude asks before each command that creates, changes or costs something:
- the server, static IP and firewall
- DNS
- the bucket and the IAM user
- the Cognito URLs
- server setup and deploys

## Steps

### 0. Agent rules and the deploy agent (first)
- **Both `AGENTS.md` files** (`rpv-api/AGENTS.md`, `rpv-frontend/AGENTS.md`) get a "Deployment exception" section:
  - The dedicated deploy agent does deployments.
  - For deployment only, it may edit either repo's deploy files and run AWS CLI, SSH and Docker commands on the server.
  - Frontend and backend deploy separately; together only when the user asks.
  - It asks before every change to AWS or production, and never prints or commits secrets.
- **Deploy agent:** `.claude/agents/rpv-deploy.md`, with an identical copy in both repos so it can be started from either.
  - A note at the top says to keep both copies in sync.
  - Frontmatter: `name`, `description`, `tools: Bash, Read, Grep, Glob, Edit, Write` (Edit and Write for the deploy files only).
  - Body: the runbook steps below, the two separate procedures, the order for a joint deploy (backend, then frontend), checks before deploying, checks after, and rollback.
- **`CLAUDE.md` in both repos:** one line pointing to the deploy agent.

### 1. AWS access
The user extends the permission set (console item 1 above).

### 2. Domain, server, bucket
Claude runs these with `--profile rpv`, each step approved:
1. **Domain:** check names and prices (`route53domains check-domain-availability`, `get-domain-suggestions`). The user picks a name and registers it (console item 2).
2. **Server:** a Lightsail instance (us-east-1, Ubuntu 24.04, $7 plan), a static IP, firewall rules, and automatic daily snapshots.
3. **DNS:** a Route 53 A record pointing `<domain>` at the static IP, with `www` redirecting to it.
4. **Bucket:**
   - S3 bucket with public access blocked and default encryption (SSE-S3)
   - versioning on for `files/`, and `backups/` deleted after 30 days
   - an IAM user whose policy only allows that bucket
5. **Server setup over SSH:** Docker and the Compose plugin, `unattended-upgrades` for automatic security updates, and `/srv/rpv/{frontend,api}` owned by `ubuntu`; no separate deploy user.

### 3. Changes in this repo (rpv-api)
**Done locally (2026-12-20), not deployed:**
- `/files` reads S3 (`src/fileStore.ts`, `FILES_STORAGE=s3`); tested against the bucket from a local instance.
- Baseline migration `prisma/migrations/0_init` (includes the old post-push SQL); `db:push` and `post-push.sql` are gone; `db:migrate`, `db:deploy` and `files:sync` added; the local database is marked as having `0_init`.
- `Dockerfile`, `.dockerignore`, `deploy/` (`compose.yaml`, `Caddyfile`, `backup.sh`, `production.env.example`, `deploy-api.sh`, `README.md`): a self-contained manual guide, and `yarn deploy` / `deploy:list` / `deploy:rollback` / `deploy setup`.
- Not yet checked: the Docker build, the Caddyfile and `0_init` on an empty database (no Docker locally); all three are checked on the server before the first deploy.

- **S3 file storage:**
  - New settings: `FILES_STORAGE=local|s3`, plus `S3_BUCKET`, `AWS_REGION` and the bucket user's keys.
  - The `/files/*` route in `src/app.ts` (today `express.static(filesDir)`) streams the file from S3 after the same token check.
  - `Document.url` and `requiresSignIn` don't change, so the frontend doesn't either.
  - New dependency: `@aws-sdk/client-s3`.
  - Upload today's `storage/files` (1.7 MB). (Done with step 2.4.)
  - Locally, the API reads the same bucket with the developer's SSO profile (`AWS_PROFILE=rpv`, no stored keys); production uses the bucket user's keys from `/srv/rpv/api/.env.s3`. Document URLs stay `<API_URL>/files/...` in both.
- **Migrations:**
  - Create a baseline with `prisma migrate`, folding in `prisma/sql/post-push.sql` (the generated `year` column and the check constraints).
  - Production runs `prisma migrate deploy`.
  - Update the "No migrations for now" rule in `AGENTS.md`, and the README.
- **Docker:**
  - `Dockerfile`: Node 24, `yarn install --frozen-lockfile`, `prisma generate`, a non-root user, and a healthcheck on `/health`.
  - `.dockerignore`: excludes `.env`, `local-seeds/` and `storage/`.
- **`deploy/`**, the server's source of truth:
  - `compose.yaml`: caddy, api, db, backup
  - `Caddyfile`: the routes above; `index.html` is never cached, files in `/assets/*` are cached permanently
  - `backup.sh`
  - `.env.production.example`
  - `README.md`: the runbook for deploying, rolling back, restoring, the database tunnel and updates
- **Production settings:**
  - `NODE_ENV=production`, `AUTH_PROVIDER=cognito`
  - `DATABASE_URL` on the Compose network
  - `API_URL`, `FRONTEND_URL` and `CORS_ORIGINS`, all `https://<domain>`
  - a new random `SIGN_IN_LINK_SECRET`
  - the Cognito ids

### 4. Changes in rpv-frontend
**Done (2026-12-20):** `.env.production`, a self-contained manual guide `DEPLOY.md`, and `scripts/deploy.sh` (`yarn deploy`, `yarn deploy:list`, `yarn deploy:rollback`). The backend gets the same: `deploy/README.md` plus a deploy script, written with step 3.

- **`.env.production`** (committed; no secrets):
  - `VITE_GRAPHQL_URL=https://<domain>/graphql`
  - `VITE_COGNITO_REDIRECT_SIGN_IN=https://<domain>/auth/callback`
  - `VITE_COGNITO_REDIRECT_SIGN_OUT=https://<domain>/`
  - the same pool, client and domain values as `.env.example`
- **`DEPLOY.md`:** a short pointer to the deploy agent and this repo's `deploy/README.md`.
- **`auth-cognito.md`:** update "Configuration → Production".

### 5. Cognito
- Run `update-user-pool-client` to add the production callback and sign-out URLs.
- Pass the **full** existing settings: per [`AWS-Cognito-Management.md`](../AWS-Cognito-Management.md), any setting left out resets to its default.
- Google's OAuth client needs no change, because it redirects to the Cognito domain.

### 6. First deploy
- **Backend:**
  1. On the server, `git pull` (GitHub `juandsierra82/rpv-api`).
  2. `docker compose build api`, then `docker compose up -d`.
  3. `prisma migrate deploy`.
  4. Seed from the user's machine through the SSH tunnel (`yarn db:seed:local`), so `local-seeds/seed.json` never leaves the machine.
- **Frontend:**
  1. Locally, `yarn typecheck && yarn lint && yarn build`.
  2. Upload `dist/` to `/srv/rpv/frontend/releases/<timestamp>`.
  3. Point the `current` symlink at it. Rolling back is pointing it back; keep the last 5 releases.

### Ongoing deploys (deploy agent)
- **Frontend only:** checks and build locally → upload the release → switch the symlink → check the live site.
- **Backend only:**
  1. Checks first: `yarn typecheck`, `yarn lint`.
  2. On the server: pull, build, `migrate deploy`, `up -d api`.
  3. Check the live site.
  4. Rolling back is redeploying the previous image tag.
- **Joint** (only when the user asks): backend first, then frontend.
- Tests run only if the user asks, per both repos' rules.

## Files
- **New:**
  - deploy agent: `rpv-api/.claude/agents/rpv-deploy.md`, `rpv-frontend/.claude/agents/rpv-deploy.md`
  - frontend: `rpv-frontend/.env.production`, `rpv-frontend/DEPLOY.md`
  - this repo: `Dockerfile`, `.dockerignore`, `deploy/{compose.yaml,Caddyfile,backup.sh,.env.production.example,README.md}`, `prisma/migrations/`
- **Changed:**
  - both repos: `AGENTS.md`, `CLAUDE.md`
  - this repo: `src/app.ts` (plus a small storage module in `src/`), `src/config/env.ts`, `.env.example`, `README.md`, `package.json`
  - frontend: `auth-cognito.md`

## Verification
- **Locally:**
  - Both repos: `yarn typecheck`, `yarn lint`, `yarn format:check`; the frontend also `yarn build`.
  - `docker compose -f deploy/compose.yaml up` with `FILES_STORAGE=s3` against the real bucket.
  - Check `/health`, and a protected PDF with a token (200) and without one (401).
- **Production:**
  - `https://<domain>` loads with a valid certificate, and `/health` returns 200.
  - Sign in with Google: you land back on the site, and documents and PDFs load.
  - Log out passes through Cognito.
  - A sign-in link works and shows the guest banner.
  - `http://` redirects to `https://`.
  - Port 5432 can't be reached from outside (`nc -z` from the local machine fails), and SSH only works from the user's IP.
- **Backups:** the next morning a `backups/` file exists. Restore it once into a scratch database through the tunnel.
- **Rollback drill:** switch the frontend symlink back and forth, and redeploy the previous API image.
