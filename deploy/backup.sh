#!/usr/bin/env bash
# Nightly database backup to S3 (backups/, deleted by the bucket after 30 days).
# Runs on the server from cron (/etc/cron.d/rpv-backup, installed by `yarn deploy setup`).
# Restoring: deploy/README.md.
set -euo pipefail

BUCKET=royalpalmvillas-org
NAME="rpv-$(date -u +%Y%m%d-%H%M%S).dump"

docker exec rpv-db pg_dump -U rpv -d rpv --format=custom |
  docker run --rm -i --env-file /srv/rpv/api/.env.s3 -e AWS_DEFAULT_REGION=us-east-1 amazon/aws-cli \
    s3 cp - "s3://$BUCKET/backups/$NAME" --only-show-errors

echo "$(date -u +%FT%TZ) backup ok: $NAME"
