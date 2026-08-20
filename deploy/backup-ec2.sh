#!/usr/bin/env sh
set -eu

deploy_dir=/home/ec2-user/growingman
backup_dir="$deploy_dir/runtime-backups"
stamp=$(date -u +%Y%m%d-%H%M%S)
db_file="saas_db-$stamp.dump"
minio_file="minio-data-$stamp.tar.gz"

mkdir -p "$backup_dir"

docker exec growingman-backend-postgres-1 \
  pg_dump -Fc -U icon_admin -d saas_db -f "/tmp/$db_file"
docker cp "growingman-backend-postgres-1:/tmp/$db_file" "$backup_dir/$db_file"
docker exec growingman-backend-postgres-1 rm -f "/tmp/$db_file"

docker run --rm \
  --mount type=volume,source=growingman-backend_minio-data,target=/data,readonly \
  --mount type=bind,source="$backup_dir",target=/backup \
  postgres:15-alpine \
  tar -czf "/backup/$minio_file" -C /data .

docker run --rm \
  --mount type=bind,source="$backup_dir",target=/backup,readonly \
  postgres:15-alpine \
  pg_restore --list "/backup/$db_file" >/dev/null

sha256sum "$backup_dir/$db_file" "$backup_dir/$minio_file" \
  >"$backup_dir/checksums-$stamp.sha256"

# Mantém sete dias completos e evita crescimento indefinido do disco pequeno.
find "$backup_dir" -type f -mtime +7 -delete
