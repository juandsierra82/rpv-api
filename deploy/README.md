# Deploying the API

This file covers everything needed to deploy and run the API (this repo) in production by hand. The website (rpv-frontend) deploys separately with its own guide, `rpv-frontend/DEPLOY.md`. The two never depend on each other's deploy. When both need deploying, do the API first, then the website.

The `rpv-deploy` agent (`.claude/agents/rpv-deploy.md`) runs these same commands. The plan and its status: [`../intents/deployment-plan.md`](../intents/deployment-plan.md).

## How it works

| | |
|---|---|
| Site and API | https://royalpalmvillas.org (API at `/graphql`, `/files/*`, `/health`) |
| Server | AWS Lightsail `rpv-prod`, Ubuntu 24.04, 1 GB + 1 GB swap, static IP `34.232.111.171`, us-east-1 |
| SSH | host `rpv` in `~/.ssh/config` (user `ubuntu`, key `~/.ssh/rpv-prod.pem`) |
| Document files and person photos | S3 bucket `royalpalmvillas-org`, under `files/` (photos under `files/avatars/`; private; the API streams them after the sign-in check). Browsers upload photos straight to the bucket with presigned POSTs; its CORS rule allows POST from `https://royalpalmvillas.org` only. Local development uses the separate bucket `royalpalmvillas-org-dev` (CORS: `http://localhost:5173`) |
| Backups | nightly `pg_dump` to `s3://royalpalmvillas-org/backups/` (kept 30 days), plus Lightsail's daily server snapshot (3 AM Miami) |
| Billing alert | AWS budget `rpv-monthly`, $17/month, emails at 80% and 100% |

Three Docker containers run on the server (`deploy/compose.yaml`, Compose project `rpv`):
- **caddy:** ports 80/443 and automatic HTTPS certificates. It sends `/graphql`, `/files/*` and `/health` to the API, and serves the website's live release for everything else (`deploy/Caddyfile`).
- **api:** the image built from this repo's `Dockerfile`, tagged with the commit it was built from (`rpv-api:<commit>`).
- **db:** Postgres 16, its data in the Docker volume `rpv_pgdata`. It's reachable only from the server itself (`127.0.0.1:5432`), and from your machine through an SSH tunnel.

On the server:

```
/srv/rpv/api/
  .env              production settings and the two secrets (mode 600; from production.env.example)
  .env.s3           the bucket user's access keys (mode 600)
  release.env       API_TAG=<commit> of the live release
  releases/<commit>/  the source of each deployed commit (last 5)
  current ->        the live release
  caddy/Caddyfile   copied from the live release
  backup.log        output of the nightly backup
/srv/rpv/frontend/  the website's releases (rpv-frontend DEPLOY.md)
```

- A deploy uploads a commit, builds its image on the server, applies new database migrations, then switches the API container to the new image.
- Only **committed** code is deployed (`git archive HEAD`). Uncommitted changes never reach the server.
- The secrets exist only on the server; they're never printed or stored in either repo.

## One-time setup on your machine

1. **SSH key:** `~/.ssh/rpv-prod.pem`, readable only by you (`chmod 600`). If you lose it, make a new one in the Lightsail console. AWS can't give you the old one again.
2. **SSH config:** `~/.ssh/config` needs:
   ```
   Host rpv
     HostName 34.232.111.171
     User ubuntu
     IdentityFile ~/.ssh/rpv-prod.pem
     IdentitiesOnly yes
   ```
3. **Test it:** `ssh rpv 'docker ps'` should list the containers once the first deploy has run. A timeout means see "SSH stopped working" below.
4. **Tools:** `yarn install` in this repo, plus `ssh`, `git` and `curl`. Docker isn't needed on your machine; images are built on the server.

## One-time setup on the server

Done already (2026-12-20): Docker, automatic security updates, swap, `/srv/rpv`, and `.env.s3`. The remaining part runs once, before the first deploy:

```
yarn deploy setup
```

It does four things, and keeps anything that already exists:
- creates `/srv/rpv/api/.env` from `deploy/production.env.example`, filling in `POSTGRES_PASSWORD` and `SIGN_IN_LINK_SECRET` with random values on the server
- creates the `releases/` and `caddy/` folders
- schedules the nightly backup in `/etc/cron.d/rpv-backup` (07:30 UTC, 2:30 AM Miami)
- downloads the `amazon/aws-cli` image the backup uses

**To change a setting later:**
1. Edit it on the server with `ssh rpv`, then `nano /srv/rpv/api/.env`.
2. Restart the API with `yarn deploy:rollback <live id>`, which re-applies the same release. You get the live id from `yarn deploy:list`.

## Deploy

```
yarn deploy
```

It asks once before changing anything on the server, and stops at the first problem.

The script does these steps in order. Each can also be run by hand. In the server steps, `C` stands for:

```
docker compose -f /srv/rpv/api/releases/$ID/deploy/compose.yaml --env-file /srv/rpv/api/.env --env-file /srv/rpv/api/release.env
```

1. **Commit.** Only committed code goes out, and `yarn deploy` refuses to run with uncommitted changes.
   ```
   git status
   ID=$(git rev-parse --short=12 HEAD)
   ```
2. **Run the checks.**
   ```
   yarn typecheck && yarn lint && yarn format:check && yarn test --allowOnly=false && yarn test:db --allowOnly=false
   ```
   `--allowOnly=false` makes a leftover `.only` in a test count as a failure; it would silently skip the other tests.
3. **Upload the commit.**
   ```
   git archive --format=tar HEAD | ssh rpv "mkdir -p /srv/rpv/api/releases/$ID && tar -x -C /srv/rpv/api/releases/$ID"
   ```
4. **Build the image on the server.** This takes 1–3 minutes.
   ```
   ssh rpv "docker build -t rpv-api:$ID /srv/rpv/api/releases/$ID"
   ```
5. **Apply new migrations.** Start the database if needed, then run `prisma migrate deploy` with the new image.
   ```
   ssh rpv "echo API_TAG=$ID > /srv/rpv/api/release.env"
   ssh rpv "$C up -d --wait db && $C run --rm --no-deps api node_modules/.bin/prisma migrate deploy"
   ```
   The script writes the tag to a temporary `release.env.next` instead, so the live tag only changes in step 6.
6. **Start the release.** Copy its Caddyfile, start the containers on the new image, wait until they're healthy, reload Caddy, then point `current` at the release.
   ```
   ssh rpv "install -m 644 /srv/rpv/api/releases/$ID/deploy/Caddyfile /srv/rpv/api/caddy/Caddyfile \
     && echo API_TAG=$ID > /srv/rpv/api/release.env \
     && $C up -d --wait \
     && docker exec rpv-caddy-1 caddy reload --config /etc/caddy/Caddyfile \
     && ln -sfn /srv/rpv/api/releases/$ID /srv/rpv/api/current"
   ```
7. **Remove old releases.** Keep the last 5 release folders and their images.
8. **Check.** `curl https://royalpalmvillas.org/health` should answer `{"status":"ok","database":"ok"}`.

`yarn deploy --yes` skips the question. Use it only when you've already decided to deploy, for example when the agent runs it after your approval.

### The first deploy
1. `yarn deploy setup`, then `yarn deploy`. The first `migrate deploy` creates all tables (migration `0_init`).
2. Load the data from your machine through the tunnel (see "The production database"):
   ```
   DATABASE_URL="postgresql://rpv:<password>@localhost:5433/rpv?schema=public" yarn db:seed:local
   ```
   That way `local-seeds/seed.json` never leaves your machine. The seed also copies files into the local `storage/files`; they're already in the bucket. For new ones, run `yarn files:sync:prod`.
3. Deploy the website (rpv-frontend `DEPLOY.md`). Until then, the site address shows an empty page; `/health` already works.

## Check it worked

- `yarn deploy` checks `/health` automatically.
- **By hand:**
  - `ssh rpv 'docker ps'` shows all three containers running, with `rpv-api-1` and `rpv-db` marked healthy.
  - `ssh rpv 'docker logs --tail 50 rpv-api-1'` shows no errors.
  - On the site, sign in, open Documents, and open a PDF.
- `yarn deploy:list` shows the releases on the server; `*` marks the live one.

## Roll back

```
yarn deploy:list                    # * marks the live release
yarn deploy:rollback                # back to the release before the live one
yarn deploy:rollback 27f9cfc1a2b3   # to a specific release
```

**Database migrations are not undone.** If the release you're leaving added a migration, the older code runs against the newer database. That's usually fine for added tables or columns. If it isn't, fix forward with a new commit and a new migration instead.

To roll back by hand, run step 6 above with the older release's id as `$ID`. Its image must still exist (`ssh rpv 'docker images rpv-api'`).

## The production database

Postgres is never open to the internet. Reach it through an SSH tunnel:

```
ssh -N -L 5433:127.0.0.1:5432 rpv      # leave this running in its own terminal
```

Then, on your machine, it's `localhost:5433`. The password is `POSTGRES_PASSWORD` in the server's `.env`; read it with `ssh rpv 'grep ^POSTGRES_PASSWORD= /srv/rpv/api/.env'`, and don't paste it anywhere else.

```
psql "postgresql://rpv:<password>@localhost:5433/rpv"
DATABASE_URL="postgresql://rpv:<password>@localhost:5433/rpv?schema=public" npx prisma studio
```

- Production holds real residents' data. Make changes deliberately, and run `yarn db:reset` only against your local database, never through the tunnel.
- AI agents ask before any change to the production database.

## Backups and restore

**What's kept:**
- **Nightly:** `pg_dump` at 2:30 AM Miami to `s3://royalpalmvillas-org/backups/rpv-<UTC time>.dump`, kept for 30 days. The output goes to `/srv/rpv/api/backup.log`.
- **Daily:** a Lightsail snapshot of the whole server at 3 AM Miami (Lightsail console → `rpv-prod` → Snapshots).

**Check the backups:** `aws s3 ls s3://royalpalmvillas-org/backups/ --profile rpv` (the newest should be from last night), or `ssh rpv 'tail -3 /srv/rpv/api/backup.log'`.

**Back up right now:** `ssh rpv /srv/rpv/api/current/deploy/backup.sh`

**Restore a backup:** this replaces the live data, so take a fresh backup first.
```
aws s3 cp s3://royalpalmvillas-org/backups/<file>.dump /tmp/restore.dump --profile rpv
scp /tmp/restore.dump rpv:/tmp/restore.dump
ssh rpv 'docker stop rpv-api-1 \
  && docker exec -i rpv-db pg_restore -U rpv -d rpv --clean --if-exists --no-owner < /tmp/restore.dump \
  && docker start rpv-api-1 && rm /tmp/restore.dump'
rm /tmp/restore.dump
```

To try a backup without touching live data, restore it into a scratch database instead:
1. `ssh rpv 'docker exec rpv-db createdb -U rpv rpv_check'`
2. Run the `pg_restore` command above with `-d rpv_check`.
3. Look around through the tunnel.
4. `ssh rpv 'docker exec rpv-db dropdb -U rpv rpv_check'`

**The whole server is lost:**
1. Create a new instance from the latest snapshot (Lightsail console → Snapshots → Create new instance).
2. Move the static IP `rpv-prod-ip` to it.
3. Restore the newest `.dump` if the snapshot is older than the data you need.

## Upkeep

| What | How often | How |
|---|---|---|
| OS security updates | automatic | `unattended-upgrades`; reboots at 4 AM Miami when needed. Docker restarts the containers. |
| Caddy and Postgres images | monthly | `$C pull caddy db && $C up -d --wait` on the server, with `C` as in "Deploy" but `current` in place of `releases/$ID` (Postgres stays on 16; a major version upgrade is a separate, planned job) |
| Backups | weekly glance | see "Backups and restore" |
| Disk | monthly | `ssh rpv 'df -h / && docker system df'` |
| Bucket keys | yearly, or if exposed | the `rpv-deploy` agent makes a new key for IAM user `/rpv/rpv-api-files`, writes it to `.env.s3`, redeploys, then deletes the old key |
| Domain | yearly, automatic | royalpalmvillas.org renews on 2027-12-20 ($16); keep the card on the AWS account valid |

## Troubleshooting

### SSH stopped working
The server's firewall allows SSH from one IP address only: yours when it was set up. If your home IP changed, or you're on another network, SSH times out.
- Ask the `rpv-deploy` agent to update the rule. That's an AWS change, so it asks you first.
- Or do it in the console: **Lightsail → rpv-prod → Networking → IPv4 Firewall**, edit the SSH rule, and set it to your current IP (shown at https://checkip.amazonaws.com).
- Meanwhile, Lightsail's **Connect using SSH** button opens a terminal in the browser.

### The deploy failed
- **Checks, upload or build:** nothing live changed. Fix the error and run it again.
- **Migrations:** the old release is still live. Read the error. A failed migration is marked failed in the `_prisma_migrations` table, and needs fixing before `migrate deploy` will run again (`npx prisma migrate resolve`, through the tunnel).
- **Start or health check:** `ssh rpv 'docker logs --tail 100 rpv-api-1'`, then `yarn deploy:rollback`.

### The API is down
```
ssh rpv 'docker ps -a; docker logs --tail 100 rpv-api-1'
ssh rpv "docker compose -f /srv/rpv/api/current/deploy/compose.yaml --env-file /srv/rpv/api/.env --env-file /srv/rpv/api/release.env up -d --wait"
```

### HTTPS certificate problems
Caddy gets and renews certificates by itself; it needs DNS pointing at the server and ports 80 and 443 open. Check with `ssh rpv 'docker logs --tail 100 rpv-caddy-1'`.

### Documents don't open (404 or 500)
- **404:** the file isn't in the bucket under `files/`. Check with `aws s3 ls s3://royalpalmvillas-org/files/ --recursive --profile rpv`, and upload missing ones with `yarn files:sync:prod`.
- **500:** look for S3 errors in the API log. A message like "S3 denied …" means the bucket key or policy is wrong.
