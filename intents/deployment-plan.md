# Deployment: AWS Lightsail + S3

## Live dates
**Live since 2026-12-20.** Every deploy that changes the database gets a row here, added right after it goes live.

| Date | API release | Migrations in production | Notes |
|---|---|---|---|
| 2026-12-20 | `95dcdd493212` | `0_init` | first deploy |
| 2026-12-20 | `8b2606520c61` | `0_init` (edited) | database rebuilt, data kept |
| 2026-12-22 | `4e9505ee94ce` | `0_init` (edited) | database rebuilt and seeded; the current `0_init` |
| not deployed yet | | + `20261227040000_projects_vendors_ledger` | [`projects.md`](projects.md), [`tags.md`](tags.md) |

**Before the next API deploy (AWS, ask first):** add `cognito-idp:AdminDisableUser`, `cognito-idp:AdminEnableUser` and `cognito-idp:ListUsers` on the production pool to the `rpv-cognito-invites` policy of `/rpv/rpv-api-files` (see [`invites.md`](invites.md)).

**Migrations follow deploys: one per deploy.**
- All schema changes since the last row above go into **one** new migration, however many features they cover. A deploy without schema changes has none.
- Until it's deployed, that migration is local only and is rewritten when the schema changes again.
- Once deployed, it's never edited. The next schema change starts the next migration.
- `0_init` was edited and production rebuilt while the site was being set up. That's over: production is now only migrated, so its data stays.
- Before a deploy, check that `prisma/migrations/` has at most one migration that isn't in this table.

## Status

**Status (2026-12-20):** step 0 done (agent rules + `rpv-deploy` agent in both repos). Step 1 done (inline IAM policy for users under `/rpv/` added to PowerUserAccess). Step 2.1: the user chose **royalpalmvillas.org** (royalpalmvillas.com, rpv.org and rpv.io are taken); Route 53 shows it registered, with auto-renew on. Step 2.2 done: Lightsail `rpv-prod` (bundle `micro_3_0`, Ubuntu 24.04, us-east-1a, dual-stack), static IP **34.232.111.171** (`rpv-prod-ip`), key pair `rpv-prod-key` (private key only in `~/.ssh/rpv-prod.pem` on the user's machine, host `rpv` in `~/.ssh/config`), firewall 80/443 open to all (IPv4 and IPv6), 22 only from the user's IP, automatic daily snapshots at 08:00 UTC (3 AM Miami). Step 2.3 done: Route 53 A records `royalpalmvillas.org` and `www.royalpalmvillas.org` → 34.232.111.171 (TTL 300, no AAAA because only the IPv4 address is static), resolving publicly. Step 2.5 done: packages upgraded (no reboot needed), Docker Engine 29.10.2 + Compose v5.8.1 from Docker's apt repository (log driver `local`, 10 MB x 3), `unattended-upgrades` on with automatic reboot at 09:00 UTC (4 AM Miami, after the snapshot), a 1 GB swapfile (swappiness 10), and `/srv/rpv/{frontend/releases,api}` owned by `ubuntu`. No separate `deploy` user: the `ubuntu` login (in the `docker` group) owns `/srv/rpv`, the user's decision. Billing: AWS budget `rpv-monthly`, $17/month (cost, all charges incl. tax and the domain), email alerts to the user's email at 80% and 100% actual and 100% forecast; the two older console budgets ("My Monthly Cost Budget", "My Zero-Spend Budget") were deleted, so `rpv-monthly` is the only budget. Step 2.4 done: private bucket **royalpalmvillas-org** (us-east-1, tagged Project=rpv) with all four public-access blocks on, object ownership BucketOwnerEnforced (no ACLs), default encryption SSE-S3, versioning on, a bucket policy that only denies non-HTTPS requests, and lifecycle rules (`backups/` expire after 30 days and their old versions after 1 day; old versions under `files/` kept 90 days (rule removed 2026-12-21 at the user's request: old versions are now kept indefinitely); incomplete uploads aborted after 7 days; expired delete markers removed). IAM user `/rpv/rpv-api-files` with inline policy `rpv-bucket-access`, limited to this bucket: list `files/` and `backups/`, read both, write `backups/`, write and delete `files/` (no delete on `backups/`, which only expire). Its access key exists only in `/srv/rpv/api/.env.s3` on the server (mode 600, owner `ubuntu`). The 3 PDFs from `storage/files` are uploaded under `files/` (same paths, e.g. `files/bylaws/rpv-rules-and-regulations.pdf`). **Live since 2026-12-20 (steps 3–6 done).** Server checks passed (Docker build, Caddyfile, compose, `0_init` on an empty database); the Dockerfile was fixed to install Yarn 1 with npm, because Node 26 images ship without yarn (commit 95dcdd4). `yarn deploy setup` created `/srv/rpv/api/.env` (mode 600, both secrets generated on the server), `/etc/cron.d/rpv-backup` (07:30 UTC) and pulled `amazon/aws-cli`. Live API release **95dcdd493212** (`0_init` applied; Let's Encrypt certificate; http→https and www→apex redirects; port 5432 closed from outside; `/files/*` without a token → 401). Production data is a copy of the user's local database (`pg_dump --data-only`, without `_prisma_migrations` and `sign_in_links`), matching counts: units 21, people 38, unit_owners 29, unit_residents 30, unit_transactions 0, roles 5, person_roles 7, documents 5, document_sections 7, announcements 0, users 1, user_identities 1. Document URLs stay relative (`/files/...`), so the same rows work locally and in production, both reading the bucket (`FILES_STORAGE=s3`). First backup: `s3://royalpalmvillas-org/backups/rpv-20261220-214832.dump`. Cognito app client: added `https://royalpalmvillas.org/auth/callback` and `https://royalpalmvillas.org/` (nothing else changed). Live frontend release **20261220-214942-fa7a3ac**. **Multi-use sign-in links deployed (2026-12-20):** `0_init` was edited (`sign_in_links.max_uses INTEGER NOT NULL DEFAULT 1`, `use_count INTEGER NOT NULL DEFAULT 0`), so with the user's approval the production database was rebuilt rather than migrated: fresh backup `s3://royalpalmvillas-org/backups/rpv-20261220-215709.dump`, `pg_dump --data-only` (without `_prisma_migrations`), `DROP SCHEMA public CASCADE`, deploy of API release **8b2606520c61** (`migrate deploy` applied the updated `0_init`), then `pg_restore --data-only --disable-triggers --single-transaction`; counts identical before and after (units 21, people 38, unit_owners 29, unit_residents 30, unit_transactions 0, roles 5, person_roles 7, documents 5, document_sections 7, announcements 0, users 1, user_identities 1, sign_in_links 0); the generated `unit_transactions.year` and both `documents` check constraints are present. Live frontend release **20261220-220327-804a62b**. Checks: `/health` ok/ok, site 200, the admin sign-in link form text is in the served bundle, `createSignInLink(input:{maxUses:2})` without a token → UNAUTHENTICATED (argument accepted), `/files/*` without a token → 401. Still to verify in a browser: Google sign-in, opening a PDF, a sign-in link, logout. **CloudFront Free plan (in progress, 2026-12-20):** Route 53 A `origin.royalpalmvillas.org` → 34.232.111.171 (TTL 300) added; ACM certificate for `royalpalmvillas.org` (us-east-1, DNS-validated, validation CNAME in the zone) ISSUED. API release **b7c46edcdcdd** (Caddyfile with `origin.` and `trusted_proxies`, `src/limits.ts`) and frontend **20261220-225553-5595771** are live. Distribution **E8Z18TIW43UM4** (`dcy354wc3daz7.cloudfront.net`) exists on the Free plan, with the alias, the ACM certificate, the `/graphql`, `/files/*` and `/health` behaviors and the web ACL (managed rules plus `rpv-rate-limit-per-ip`, 1000 per 5 minutes). Not done yet: tests on the `*.cloudfront.net` address and the DNS switch of the apex. **Dev bucket (2026-12-20):** local development now uses its own private bucket **royalpalmvillas-org-dev** (same blocks, encryption and HTTPS-only policy; no versioning; incomplete uploads aborted after 7 days; the 3 PDFs copied), so local tests never touch production files. **People archive (2026-12-20):** `people.archived_at` was folded into `0_init` ([`people-management.md`](people-management.md)); the local database was rebuilt (counts unchanged), production still needs the same reset with a fresh copy of the local data. **Buildings, committees and invites (2026-12-21):** further `0_init` changes ([`buildings-committees.md`](buildings-committees.md), [`invites.md`](invites.md)). The local database was moved over with a transform script; production needs the same move. Document uploads ([`document-uploads.md`](document-uploads.md)) add `documents.archived_at` and `deleted_at` to the same pending `0_init` reset (local database rebuilt, counts unchanged). **Pending production reset (decided 2026-12-21; each step needs the user's OK at the time, through `rpv-deploy`):**
**Done 2026-12-22** (release `4e9505ee94ce`; no new backup, at the user's request; production counts match the seed: buildings 1, units 21, people 38, roles 9, committees 3, seats 8, documents 5, users 1). The tunnel used local port 5435, because 5433 is taken by the local Postgres. Steps as planned:

1. A fresh database backup to `backups/`.
2. Empty the database (`DROP SCHEMA public CASCADE; CREATE SCHEMA public;` through the tunnel), then deploy the backend release. Its `migrate deploy` creates every table from the new `0_init`.
3. **Seed through the tunnel**, as at the first deploy (`yarn db:seed:local` with the tunnel's `DATABASE_URL`), so `local-seeds/seed.json` never leaves the user's machine. Compare counts with the seed's summary.
   - Decided 2026-12-21: seed, not a copy of the local database. The seed has no photos, so the user re-uploads their avatar on the live site afterwards.
   - No bucket reset: the seed's PDFs are already in production `files/`. The old production avatar stays in the bucket, unused.
4. Check the site and a PDF; the user re-uploads their photo.

IAM user `/rpv/rpv-api-files` got a second inline policy, `rpv-cognito-invites` (`cognito-idp:AdminCreateUser`, `AdminDeleteUser` and `AdminGetUser` on user pool `us-east-1_TYl72zQgn` only). Both buckets have one CORS rule for browser photo uploads (POST only; prod `https://royalpalmvillas.org`, dev `http://localhost:5173`); see [`user-avatars.md`](user-avatars.md). The user confirmed the production database is managed from the local machine through the SSH tunnel (`ssh -L 5433:127.0.0.1:5432 rpv`). Decided by the user: Lightsail + S3, a domain bought in AWS, and a dedicated deploy agent. Replaces the open "Deployment & auth direction" notes in [`initial-mvp.md`](initial-mvp.md). Sign-in is covered in [`authentication.md`](authentication.md).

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
- Baseline migration `prisma/migrations/0_init` (includes the old post-push SQL); `db:push` and `post-push.sql` are gone; `db:migrate`, `db:deploy` and `files:sync` (now `files:sync:dev` / `files:sync:prod`) added; the local database is marked as having `0_init`.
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
  1. Checks first (`yarn deploy` runs them and stops if one fails): `yarn typecheck`, `yarn lint`, `yarn format:check`, `yarn test`, `yarn test:db`, and at most one migration that isn't live yet (see "Live dates").
  2. On the server: pull, build, `migrate deploy`, `up -d api`.
  3. Check the live site, then add the deploy to "Live dates" if it changed the database.
  4. Rolling back is redeploying the previous image tag.
- **Joint** (only when the user asks): backend first, then frontend.
- Tests run only if the user asks, per both repos' rules.

## Security and flood protection (decided 2026-12-20)

**Decision:** start with the minimal free protection and debug if the server ever gets flooded. Don't add paid layers or extra rules until there's a real need.

### What's in place
- **Network:**
  - HTTPS only, with HSTS; `http://` and `www` redirect to `https://royalpalmvillas.org`.
  - Postgres listens on 127.0.0.1 only; SSH is open to the user's IP only, with a key.
- **Application:**
  - The API enforces authorization; `/files/*` needs a token.
  - GraphQL introspection is off in production.
  - Request bodies are limited to 1 MB.
- **API request limits** (`src/limits.ts`), counted in memory per visitor IP:
  - `/graphql`: 600 requests per 5 minutes.
  - `/files`: 120 per 5 minutes.
  - Opening sign-in links: 20 per 15 minutes.
  - GraphQL queries are limited to 10 levels deep; the website's deepest is 6. They're also limited by how much they could return (`MAX_QUERY_COST`): 100,000, and the website's biggest is 40,000.
  - Over a limit, the API answers 429 with a GraphQL-shaped `RATE_LIMITED` error.
- **Data:** the S3 bucket is private, encrypted and HTTPS-only; the server's key works only for this bucket and can't delete backups. Secrets live only on the server.
- **Upkeep:** automatic OS security updates, a non-root API container, nightly backups and daily snapshots, and the $17 billing alert.
- **AWS Shield Standard:** free and automatic. It absorbs network- and transport-level floods (layers 3–4), not floods of real web requests.

### Being added: CloudFront flat-rate **Free** plan in front of the server
**What the plan gives** (AWS docs, checked 2026-12-20: `docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html`):
- $0/month and never any overage charges.
- Always-on DDoS protection, and AWS WAF with **5 rules in total** (AWS managed rules count toward the 5).
- IP-based rate limiting per 5 minutes, and geographic blocking.
- A free ACM certificate, HTTP/3, and Route 53 included when the zone is attached.

**Allowance:**
- 1M requests and 100 GB a month. Requests blocked by WAF or DDoS protection don't count.
- A first spike up to 3× the allowance doesn't affect the service that month.
- Sustained overuse is judged over 2–3 months and may mean "fewer or more distant edge locations"; there's no blocking and no charge.
- AWS emails at 50%, 80% and 100% of the allowance.

**Not on Free:**
- bot management, CAPTCHA or JavaScript challenges, custom WAF responses
- custom cache and origin request policies (only AWS managed ones), custom response headers
- access logs and WAF logs
- "Protections for WordPress, PHP, SQL"

Those start on Pro ($15/month) or Business ($200/month).

**Limits:**
- 3 Free plans per account; each covers 1 distribution and 1 apex domain.
- 5 cache behaviors.
- A web ACL is required while on a plan.
- The account can't be on the AWS Free Tier.

**Minimal setup (the plan for now):**
- **Certificate:** an ACM certificate (us-east-1) for `royalpalmvillas.org`, validated through Route 53.
- **Origin:** `origin.royalpalmvillas.org` (an A record to the static IP). Caddy serves the site on that name too, so CloudFront reaches it over HTTPS.
- **Distribution:** on the Free plan, with the default security protections it enables, plus an IP rate-based rule if it isn't already one of the defaults.
  - `/graphql`, `/files/*` and `/health`: AWS managed CachingDisabled, plus an origin request policy that forwards everything except the Host header.
  - Everything else: CachingOptimized, which respects Caddy's `Cache-Control`: `index.html` no-cache, `/assets/*` immutable.
- **DNS:** `royalpalmvillas.org` becomes an alias to the distribution. `www` keeps pointing at the server, where Caddy redirects it to the apex.
- **Visitor IPs:** the API takes the visitor's IP from `X-Forwarded-For`, two proxies deep (CloudFront, then Caddy). Caddy passes the incoming header through (`trusted_proxies` in the Caddyfile).
- **Order:** test on the distribution's own `*.cloudfront.net` address first, including that the sign-in token reaches `/files/*` through the managed policies. Switch DNS only after that passes.

### Known gaps and next steps, if the server ever gets flooded
1. **Lock the origin to CloudFront.**
   - Today anyone who knows the IP or `origin.royalpalmvillas.org` can skip CloudFront. They could also fake `X-Forwarded-For` to slip past the API's per-IP limits.
   - Fix: CloudFront adds a secret custom origin header, and Caddy refuses requests without it. Check that custom origin headers work on Free.
   - Alternative: restrict ports 80/443 in the Lightsail firewall to CloudFront's origin-facing IP ranges (many ranges; check Lightsail's rule limits).
2. **Use the remaining WAF rules** (5 in total): AWS common rule set, known bad inputs, Amazon IP reputation list. Skip geo and anonymous-IP blocking, because residents travel and use VPNs.
3. **Move up to Pro ($15/month)** for logs and more rules, or Business for bot management, only if the Free protections aren't enough.
4. **Content-Security-Policy header:** limits which sites the pages can load scripts from. Test it against Cognito, Google sign-in and Amplify first.
5. **Uptime alert:** a free external check of `/health` that emails the user. Lightsail also has metric alarms (CPU, status checks).
6. **During an attack:**
   - CloudFront's console shows top requesters only from Pro up; on Free use the API container logs (`docker logs rpv-api-1`, which log each request with its IP) and Caddy's logs.
   - Block offending IPs with a WAF IP rule, or temporarily lower the rate-based rule.
   - If it gets past CloudFront, scale the Lightsail instance up (snapshot, then a larger bundle).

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
