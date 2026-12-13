#!/bin/sh
# API for the browser tests: an empty database, migrations, admin + demo catalog, then uvicorn.
# The log goes to e2e/.logs/backend.log (the password-reset test reads the reset link from it).
set -e
E2E_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$E2E_DIR/../backend"
export PYTHONPATH="$PWD${PYTHONPATH:+:$PYTHONPATH}"  # reset_db.py imports the app

PYTHON="${PYTHON:-python}"
export DATABASE_URL="${E2E_DATABASE_URL:-postgresql+psycopg://kyko:kyko@localhost:5432/kyko_e2e}"
export JWT_SECRET="e2e-secret-with-enough-length-for-hs256"
export ADMIN_EMAIL=admin ADMIN_PASSWORD=admin12345 SEED_DEMO=true SMTP_HOST=""
export EMAIL_LOG_BODY=true  # the password-reset test reads the link from the log
export RATE_SOURCE_URL=""  # tests type the dollar rate; they never ask the real mig.kz
export FRAGRANCE_SOURCE_URL=""  # no card suggestions from Parfumo in tests
export TELEGRAM_BOT_TOKEN=""  # no order messages from test orders, even with a token in .env
export EXPO_PUSH_URL=""  # no order notifications to Expo from test orders
# Every test comes from 127.0.0.1: the limits per client address (app/services/throttle.py) would
# stop a run that signs up dozens of customers and places their orders. The per-email password
# lockout (10 wrong passwords) stays as on the live site: security.spec checks it. So does the
# count per email over all addresses (LIMIT_LOGIN_FAILURES_PER_EMAIL, 100): from one address an
# email gets at most 10 wrong passwords in 15 minutes, so a run never reaches it.
export LIMIT_REGISTRATIONS_PER_IP=100000 LIMIT_GUEST_ORDERS_PER_IP=100000
export LIMIT_ORDERS_PER_USER=100000 LIMIT_LOGIN_FAILURES_PER_IP=100000 LIMIT_EVENTS_PER_IP=100000

mkdir -p "$E2E_DIR/.logs"
LOG="$E2E_DIR/.logs/backend.log"
: > "$LOG"
"$PYTHON" "$E2E_DIR/scripts/reset_db.py" >> "$LOG" 2>&1
"$PYTHON" -m app.cli migrate >> "$LOG" 2>&1
"$PYTHON" -m app.cli bootstrap >> "$LOG" 2>&1
exec "$PYTHON" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 >> "$LOG" 2>&1
