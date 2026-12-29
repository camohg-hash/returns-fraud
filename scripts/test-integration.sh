#!/bin/bash
# CODE-01: starts a throw-away database and server, runs tests/integration.mjs, then stops everything.
# Needs PostgreSQL running locally with psql and createdb on the PATH.
set -u
cd "$(dirname "$0")/.."
export TEST_DB=${TEST_DB:-returns_fraud_test}
export PORT=3100
LOG=$(mktemp)
# The queue's "Simulate Incoming" returns, written out so the tests can send them like the button does.
export SIM_SPECS=$(mktemp)
node --import tsx -e "import('./src/engine/liveFeed.ts').then(m=>require('fs').writeFileSync(process.env.SIM_SPECS,JSON.stringify([0,1,2,3,4,5].map(i=>m.buildIncomingReturnEventPayload(i)))))" || exit 1
psql postgres -qc "DROP DATABASE IF EXISTS $TEST_DB" -c "CREATE DATABASE $TEST_DB" || exit 1
export AUTH_SESSION_SECRET=test-secret-for-ci-1234567890-abcdef DATABASE_URL="postgres://localhost/$TEST_DB" SEED_DEMO_MERCHANTS=false PASSWORD_BREACH_CHECK=off FRAUD_AGENT_API_KEY=platformkey-test-1234567890 RMS_WEBHOOK_SECRET=whsec-test-1234567890abcdef LOG_LEVEL=info SERVER_LOG=$LOG MAX_INVITATIONS_PER_SHOP=3
PID=""
# node runs the server directly (not through npx), so stopping PID really stops the server.
start(){ node --import tsx server.ts > "$LOG" 2>&1 & PID=$!; for i in $(seq 1 60); do curl -s localhost:$PORT/api/v1/health >/dev/null && return 0; sleep 1; done; echo "server did not start"; cat "$LOG"; return 1; }
stop(){ if [ -n "$PID" ]; then kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; fi; PID=""; }
trap stop EXIT
# Every account needs a shop, so the first phase starts with the demo shops to sign people up into.
# They are removed before the main phase, which starts with no shops.
export SEED_DEMO_MERCHANTS=true
start || exit 1; node tests/integration.mjs pre || { stop; exit 1; }; stop
export SEED_DEMO_MERCHANTS=false
psql "$TEST_DB" -qc "DELETE FROM tenants" -c "UPDATE accounts SET data = data || '{\"isAdmin\":true,\"role\":\"store_manager\",\"verificationStatus\":\"verified\",\"status\":\"active\"}'::jsonb WHERE id='qa.admin'" \
  -c "UPDATE accounts SET data = data || '{\"role\":\"fraud_analyst\",\"verificationStatus\":\"verified\",\"status\":\"active\"}'::jsonb WHERE id='qa.analyst'" \
  -c "UPDATE accounts SET data = data || '{\"role\":\"fraud_analyst\",\"verificationStatus\":\"verified\",\"status\":\"active\"}'::jsonb WHERE id='qa.temp'" \
  -c "UPDATE accounts SET data = data || '{\"verificationStatus\":\"verified\",\"status\":\"active\"}'::jsonb WHERE id='qa.shopper'"
start || exit 1; node tests/integration.mjs post; CODE=$?; stop
psql postgres -qc "DROP DATABASE IF EXISTS $TEST_DB WITH (FORCE)"
exit $CODE
