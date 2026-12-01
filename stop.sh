#!/bin/bash
# Stop Outpost Head Bot without removing the container or data.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
docker compose stop
echo "Stopped. Start again with ./start.sh"
