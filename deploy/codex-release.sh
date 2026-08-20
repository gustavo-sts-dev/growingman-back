#!/bin/sh
set -eu

ARCHIVE_PATH="${1:?Informe o arquivo de release}"
APP_DIR=/home/ec2-user/growingman
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ROLLBACK_IMAGE="growingman-backend:rollback-${STAMP}"

cd "$APP_DIR"

./deploy/backup-ec2.sh

if docker image inspect growingman-backend:ec2 >/dev/null 2>&1; then
  docker tag growingman-backend:ec2 "$ROLLBACK_IMAGE"
fi

tar -xzf "$ARCHIVE_PATH" -C "$APP_DIR"
docker build -f deploy/Dockerfile.prebuilt -t growingman-backend:next .
docker tag growingman-backend:next growingman-backend:ec2

if ! docker compose --env-file .env.production -f compose.ec2.yml up -d --wait; then
  if docker image inspect "$ROLLBACK_IMAGE" >/dev/null 2>&1; then
    docker tag "$ROLLBACK_IMAGE" growingman-backend:ec2
    docker compose --env-file .env.production -f compose.ec2.yml up -d --wait
  fi
  exit 1
fi

curl --fail --silent --show-error https://grow.gustavo-s-sts.com.br/health/live
curl --fail --silent --show-error https://grow.gustavo-s-sts.com.br/health/ready
docker compose --env-file .env.production -f compose.ec2.yml ps
