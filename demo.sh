#!/usr/bin/env bash
# postmortem demo: tests, one full fixture analysis, and the eval.
# Zero dependencies, no network, no API keys.
set -euo pipefail
cd "$(dirname "$0")"

echo "== 1. test suite =="
node --test "tests/**/*.test.js"

echo ""
echo "== 2. analyze a fixture incident (database connection pool exhaustion) =="
node bin/postmortem.js analyze fixtures/incidents/db-pool-exhaustion.jsonl

echo ""
echo "== 3. fixture eval (fixture-based) =="
node eval/run-eval.js

echo ""
echo "Demo complete. Try another incident:"
echo "  node bin/postmortem.js fixtures"
echo "  node bin/postmortem.js analyze fixtures/incidents/memory-leak-crashloop.jsonl --out /tmp/postmortem.md"
