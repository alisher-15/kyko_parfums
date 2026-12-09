#!/bin/sh
# The API for the native gate: a fresh PostgreSQL database with migrations, the demo catalog and
# the accounts the Maestro flows sign in with, then uvicorn on 127.0.0.1:8000 in the background.
#   retail@example.com / password123   a retail customer (demo data)
#   owner@example.com  / admin12345    the owner (admin role): the «Админка» tab
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/backend"
export PYTHONPATH="$PWD${PYTHONPATH:+:$PYTHONPATH}"
PYTHON="${PYTHON:-python}"
export DATABASE_URL="${GATE_DATABASE_URL:-postgresql+psycopg://kyko:kyko@localhost:5432/kyko_gate}"
export JWT_SECRET="gate-secret-with-enough-length-for-hs256"
export ADMIN_EMAIL=owner@example.com ADMIN_PASSWORD=admin12345 SEED_DEMO=true SMTP_HOST=""
export RATE_SOURCE_URL="" TELEGRAM_BOT_TOKEN="" EXPO_PUSH_URL="" SENTRY_DSN=""
export CORS_ORIGINS='["http://localhost:8081"]'

LOG="${GATE_LOG:-$ROOT/native/backend.log}"
: > "$LOG"
"$PYTHON" -m app.cli migrate >> "$LOG" 2>&1
"$PYTHON" -m app.cli bootstrap >> "$LOG" 2>&1
nohup "$PYTHON" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 >> "$LOG" 2>&1 &
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8000/api/health >/dev/null 2>&1; then echo "backend is up"; exit 0; fi
  sleep 1
done
echo "backend did not start" >&2
tail -40 "$LOG" >&2
exit 1
