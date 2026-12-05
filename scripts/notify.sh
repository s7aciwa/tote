#!/usr/bin/env bash
# Usage: scripts/notify.sh "<title>" "<one line body>"
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$ROOT/.env" ]; then set -a; . "$ROOT/.env"; set +a; fi
title="${1:-Tote}"
body="${2:-}"
if [ "${HERDR_ENV:-}" = 1 ]; then
  herdr notification show "$title" --body "$body" --sound request >/dev/null 2>&1 || true
fi
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ]; then
  curl -fsS -m 15 -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" \
    --data-urlencode "text=[Tote] ${title}: ${body}" >/dev/null 2>&1 || true
fi
