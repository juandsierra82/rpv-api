#!/usr/bin/env bash
# Deploys the API to the production server. Manual steps and background: deploy/README.md.
#
#   deploy/deploy-api.sh                 check, upload, build, migrate, start, verify (asks first)
#   deploy/deploy-api.sh --yes           same, without the confirmation question
#   deploy/deploy-api.sh list            show the releases on the server; * marks the live one
#   deploy/deploy-api.sh rollback        switch back to the release before the live one
#   deploy/deploy-api.sh rollback <id>   switch to a given release (an id from `list`)
#   deploy/deploy-api.sh setup           one-time server setup (secrets, folders, backup schedule)
#
# Settings (environment variables, all optional):
#   RPV_SSH_HOST  SSH host for the server (default: rpv, from ~/.ssh/config)
#   RPV_SITE_URL  public address (default: https://royalpalmvillas.org)
set -euo pipefail

SSH_HOST="${RPV_SSH_HOST:-rpv}"
SITE_URL="${RPV_SITE_URL:-https://royalpalmvillas.org}"
BASE=/srv/rpv/api
RELEASES="$BASE/releases"
KEEP=5

cd "$(dirname "$0")/.."

step() { printf '\n==> %s\n' "$*"; }
fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

remote() { ssh -o BatchMode=yes "$SSH_HOST" "$@"; }

# Docker Compose on the server for one release: its compose file, the secrets and the image tag.
compose_cmd() {
  echo "docker compose -f $RELEASES/$1/deploy/compose.yaml --env-file $BASE/.env --env-file $BASE/release.env"
}

check_server() {
  remote true 2>/dev/null ||
    fail "can't connect to '$SSH_HOST' over SSH. See \"SSH stopped working\" in deploy/README.md."
  remote "test -f $BASE/.env && test -f $BASE/.env.s3" ||
    fail "$BASE/.env or .env.s3 is missing on the server. Run the one-time setup first (deploy/README.md)."
}

live_release() { remote "basename \"\$(readlink $BASE/current)\"" 2>/dev/null || true; }

list_releases() {
  local live
  live="$(live_release)"
  remote "ls -1tr $RELEASES 2>/dev/null" | while read -r id; do
    if [[ "$id" == "$live" ]]; then echo "* $id"; else echo "  $id"; fi
  done
}

# Starts a release: Caddyfile, image tag, containers, then waits until the API is healthy.
start_release() {
  local id="$1"
  remote bash -s <<EOF
set -euo pipefail
install -m 644 $RELEASES/$id/deploy/Caddyfile $BASE/caddy/Caddyfile
echo "API_TAG=$id" > $BASE/release.env
$(compose_cmd "$id") up -d --wait --wait-timeout 120
docker exec rpv-caddy-1 caddy reload --config /etc/caddy/Caddyfile >/dev/null
ln -sfn $RELEASES/$id $BASE/current.next && mv -T $BASE/current.next $BASE/current
EOF
  echo "Live release: $id"
}

verify() {
  step "Checking $SITE_URL/health"
  local body
  if body="$(curl -fsS --max-time 15 "$SITE_URL/health")"; then
    echo "OK: $body"
  else
    echo "Warning: $SITE_URL/health didn't answer 200. Check the logs: ssh $SSH_HOST 'docker logs --tail 50 rpv-api-1'"
    return 1
  fi
}

deploy() {
  local assume_yes="${1:-}"

  step "Checking the working tree"
  # The checks below run on these files, but the last commit is what goes out: they must be the same.
  local changes
  changes="$(git status --porcelain)"
  if [[ -n "$changes" ]]; then
    printf '%s\n' "$changes"
    fail "there are uncommitted changes. Commit or stash them (new files too), then deploy again."
  fi
  local id
  id="$(git rev-parse --short=12 HEAD)"
  echo "Commit: $id ($(git rev-parse --abbrev-ref HEAD)) $(git log -1 --format=%s)"

  step "Type check, lint, format check"
  yarn -s typecheck
  yarn -s lint
  yarn -s format:check

  # deploy-api.test.ts fails if any of these checks is removed.
  # --allowOnly=false: a leftover `.only`, which would skip the other tests, counts as a failure.
  step "Unit tests"
  yarn -s test --allowOnly=false

  step "Database tests (on a temporary local Postgres)"
  yarn -s test:db --allowOnly=false

  step "Checking the server"
  check_server
  local live
  live="$(live_release)"
  [[ "$live" != "$id" ]] || echo "Note: $id is already live; it will be rebuilt and restarted."

  if [[ "$assume_yes" != "--yes" ]]; then
    printf '\nDeploy API release %s to %s (live now: %s)? [y/N] ' "$id" "$SITE_URL" "${live:-none}"
    read -r answer
    [[ "$answer" == "y" || "$answer" == "Y" ]] || fail "cancelled; nothing was changed."
  fi

  step "Uploading commit $id"
  git archive --format=tar HEAD |
    remote "rm -rf $RELEASES/$id && mkdir -p $RELEASES/$id && tar -x -C $RELEASES/$id"

  step "Building the image rpv-api:$id on the server"
  remote "docker build --quiet -t rpv-api:$id $RELEASES/$id"

  step "Applying database migrations"
  remote bash -s <<EOF
set -euo pipefail
echo "API_TAG=$id" > $BASE/release.env.next
$(compose_cmd "$id" | sed 's/release.env/release.env.next/') up -d --wait db
$(compose_cmd "$id" | sed 's/release.env/release.env.next/') run --rm --no-deps api node_modules/.bin/prisma migrate deploy
rm $BASE/release.env.next
EOF

  step "Starting release $id"
  start_release "$id"

  step "Removing old releases (keeping the last $KEEP)"
  remote bash -s <<EOF
set -euo pipefail
cd $RELEASES
for old in \$(ls -1t | tail -n +$((KEEP + 1))); do
  [ "\$old" = "$id" ] && continue
  rm -rf -- "\$old"
  docker image rm "rpv-api:\$old" >/dev/null 2>&1 || true
done
docker image prune -f >/dev/null
EOF

  verify
  printf '\nDone. Roll back with: yarn deploy:rollback\n'
}

rollback() {
  check_server
  local target="${1:-}" live
  live="$(live_release)"
  if [[ -z "$target" ]]; then
    target="$(remote "ls -1tr $RELEASES" | grep -B1 -x "$live" | head -1)"
    [[ -n "$target" && "$target" != "$live" ]] || fail "no release older than the live one ($live)."
  fi
  remote "docker image inspect rpv-api:$target >/dev/null 2>&1" ||
    fail "the image rpv-api:$target is no longer on the server; deploy that commit instead."
  echo "Note: database migrations are not undone. If $live added one, check that $target still works with it."
  step "Switching the API back to $target"
  start_release "$target"
  verify
}

setup() {
  remote true 2>/dev/null || fail "can't connect to '$SSH_HOST' over SSH."
  remote "test -f $BASE/.env.s3" ||
    fail "$BASE/.env.s3 (the bucket keys) is missing; it is created with the S3 bucket user (deploy/README.md)."
  step "One-time setup on the server (existing files are kept)"
  # The example file goes over stdin; the two secrets are generated on the server and never printed.
  # shellcheck disable=SC2016 # $(openssl …) must run on the server, not here.
  remote 'umask 077; if test -f '"$BASE"'/.env; then cat >/dev/null; echo ".env exists, kept"; else
    sed -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" \
        -e "s/^SIGN_IN_LINK_SECRET=.*/SIGN_IN_LINK_SECRET=$(openssl rand -hex 32)/" > '"$BASE"'/.env
    echo ".env created"; fi' <deploy/production.env.example
  remote bash -s <<EOF
set -euo pipefail
mkdir -p $RELEASES $BASE/caddy
chmod 600 $BASE/.env $BASE/.env.s3
echo '30 7 * * * ubuntu $BASE/current/deploy/backup.sh >> $BASE/backup.log 2>&1' | sudo tee /etc/cron.d/rpv-backup >/dev/null
sudo chmod 644 /etc/cron.d/rpv-backup
docker pull --quiet amazon/aws-cli >/dev/null
echo 'folders, backup schedule (07:30 UTC = 2:30 AM Miami) and aws-cli image ready'
EOF
}

case "${1:-}" in
  "" | --yes) deploy "${1:-}" ;;
  list) check_server && list_releases ;;
  rollback) rollback "${2:-}" ;;
  setup) setup ;;
  *) fail "unknown command '$1'. Use: deploy-api.sh [--yes] | list | rollback [id] | setup" ;;
esac
