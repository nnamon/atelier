#!/bin/sh
# Restores a Dockerised Atelier from its backup folder: scripts/restore.sh [latest|<snapshot id>]
# Set ATELIER_CONTAINER if the container is not called navuln-atelier.
set -eu
container="${ATELIER_CONTAINER:-navuln-atelier}"
snapshot="${1:-latest}"

image=$(docker inspect -f '{{.Config.Image}}' "$container")
dir=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container" | sed -n 's/^ATELIER_BACKUP_DIR=//p')
if [ -z "$dir" ]; then
  echo "Backups are not turned on for $container (ATELIER_BACKUP_DIR is not set)." >&2
  exit 1
fi

docker stop "$container" >/dev/null
# Start it again even if the restore fails; a failed restore leaves the current data in place.
trap 'docker start "$container" >/dev/null && echo "$container is running again."' EXIT
docker run --rm --volumes-from "$container" -e ATELIER_BACKUP_DIR="$dir" "$image" \
  bun run apps/server/src/backup/cli.ts restore "$snapshot"
