#!/bin/bash
# Auto-update for the VPS: if GitHub's main has new commits AND their "check" run passed, pull them and
# rebuild the container. Does nothing when already up to date, so it's safe to run often from cron:
#
#   crontab -e
#   */10 * * * * /path/to/outpost-headbot/scripts/auto-update.sh >> /path/to/outpost-headbot/logs/auto-update.log 2>&1
#
# Without the GitHub CLI (gh) it can't see check results, so it only deploys when AUTO_UPDATE_SKIP_CHECKS=1.
# It never touches .env, config.json overrides in data/, or local changes: a dirty working tree stops it.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
ts() { date '+%Y-%m-%d %H:%M:%S'; }

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "$(ts) local changes in the repo; not updating (commit or stash them first)"
  exit 0
fi

git fetch --quiet origin main
local_sha=$(git rev-parse HEAD)
remote_sha=$(git rev-parse origin/main)
[ "$local_sha" = "$remote_sha" ] && exit 0

if ! git merge-base --is-ancestor HEAD origin/main; then
  echo "$(ts) local main has commits that aren't on GitHub; not updating"
  exit 0
fi

if [ "${AUTO_UPDATE_SKIP_CHECKS:-0}" != "1" ]; then
  if ! command -v gh >/dev/null; then
    echo "$(ts) gh (GitHub CLI) isn't installed, so check results can't be read; set AUTO_UPDATE_SKIP_CHECKS=1 to deploy without them"
    exit 0
  fi
  repo=$(git remote get-url origin | sed -E 's#(git@github.com:|https://github.com/)##; s#\.git$##')
  result=$(gh api "repos/$repo/commits/$remote_sha/check-runs" --jq '[.check_runs[] | select(.name | startswith("check"))] | if length == 0 then "pending" elif all(.conclusion == "success") then "success" elif any(.status != "completed") then "pending" else "failure" end' 2>/dev/null || echo "unknown")
  case "$result" in
    success) ;;
    pending|unknown) echo "$(ts) ${remote_sha:0:7}: checks still running ($result); will try again next time"; exit 0 ;;
    *) echo "$(ts) ${remote_sha:0:7}: checks FAILED on GitHub; not deploying it"; exit 0 ;;
  esac
fi

echo "$(ts) updating ${local_sha:0:7} -> ${remote_sha:0:7}"
git log --oneline "$local_sha..$remote_sha" | sed 's/^/  /'
git merge --ff-only --quiet origin/main
docker compose up -d --build
echo "$(ts) running ${remote_sha:0:7}"
