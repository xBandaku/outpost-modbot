#!/bin/bash
# Start Outpost Head Bot (Docker, restart unless-stopped).
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
if [ ! -f .env ]; then
  echo "Missing .env (needs BOT_TOKEN). Copy .env.example and fill BOT_TOKEN first." >&2
  exit 1
fi
mkdir -p data rclone /srv/backups/headbot
chmod 700 data /srv/backups/headbot || true
chmod 600 .env
docker compose up -d --build
echo "Started. Logs: docker compose -f $(pwd)/docker-compose.yml logs -f --tail=80"
echo "Or: docker logs -f outpost-headbot"
