#!/bin/sh
# Restores a Docker Atelier container from its backup directory: scripts/restore.sh [latest|<snapshot id>]
# Set ATELIER_CONTAINER if the container name differs from navuln-atelier.
set -eu
container="${ATELIER_CONTAINER:-navuln-atelier}"
snapshot="${1:-latest}"

image=$(docker inspect -f '{{.Config.Image}}' "$container")
env=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container")
value_of() { printf '%s\n' "$env" | sed -n "s/^$1=//p"; }
dir=$(value_of ATELIER_BACKUP_DIR)
if [ -z "$dir" ]; then
  echo "Backups are not enabled for $container (ATELIER_BACKUP_DIR is not set)." >&2
  exit 1
fi

docker stop "$container" >/dev/null
# Start it again even if the restore fails; a failed restore leaves the current data in place.
trap 'docker start "$container" >/dev/null && echo "$container is running again."' EXIT
set -- -e ATELIER_BACKUP_DIR="$dir"
# Without these, it would restore to the image's default paths.
for name in ATELIER_DATA_DIR ATELIER_DB_PATH; do
  value=$(value_of "$name")
  if [ -n "$value" ]; then set -- "$@" -e "$name=$value"; fi
done
docker run --rm --volumes-from "$container" "$@" "$image" bun run apps/server/src/backup/cli.ts restore "$snapshot"
